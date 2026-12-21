package main

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/netx"
	"tailscale.com/net/tsaddr"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/util/dnsname"
)

type exitNode struct {
	ID     tailcfg.StableNodeID `json:"id"`
	Name   string               `json:"name"`
	Online bool                 `json:"online"`
}

type status struct {
	State   string               `json:"state"`
	IP      string               `json:"ip"`
	Exit    tailcfg.StableNodeID `json:"exit"`
	Exits   []exitNode           `json:"exits"`
	Ready   bool                 `json:"ready"`
	Clients int                  `json:"clients"`
	AuthURL string               `json:"authURL,omitempty"`
}

func (s status) available(id tailcfg.StableNodeID) bool {
	for _, e := range s.Exits {
		if e.ID == id && e.Online {
			return true
		}
	}
	return false
}

func describe(st *ipnstate.Status, selected tailcfg.StableNodeID) status {
	s := status{State: st.BackendState, Exit: selected, Exits: []exitNode{}}
	if len(st.TailscaleIPs) != 0 {
		s.IP = st.TailscaleIPs[0].String()
	}
	for _, p := range st.Peer {
		if !p.ExitNodeOption || p.ID == "" {
			continue
		}
		name, _, _ := strings.Cut(p.DNSName, ".")
		if name == "" {
			name = p.HostName
		}
		s.Exits = append(s.Exits, exitNode{p.ID, name, p.Online && !p.Expired})
	}
	exit := st.ExitNodeStatus
	s.Ready = s.State == "Running" && exit != nil && exit.ID == selected && exit.Online && s.available(selected)
	return s
}

type node struct {
	server *tsnet.Server
	client *local.Client
	self   tailcfg.StableNodeID
	exit   tailcfg.StableNodeID
}

func (n *node) start() error {
	lc, err := n.server.LocalClient()
	if err != nil {
		return err
	}
	n.client = lc
	return nil
}

func (n *node) apply(ctx context.Context, id tailcfg.StableNodeID) error {
	_, err := n.client.EditPrefs(ctx, &ipn.MaskedPrefs{
		Prefs:         ipn.Prefs{ExitNodeID: id, ShieldsUp: true},
		ExitNodeIDSet: true, ShieldsUpSet: true, RouteAllSet: true,
	})
	return err
}

// tsnet starts with fresh preferences. Restore only the exit chosen for this identity.
func exitKey(self tailcfg.StableNodeID) ipn.StateKey { return ipn.StateKey("pi-exit:" + self) }

func (n *node) snapshot(ctx context.Context, login bool) (status, error) {
	if n.client == nil {
		if !login {
			return status{State: "NeedsLogin", Exits: []exitNode{}}, nil
		}
		if err := n.start(); err != nil {
			return status{}, err
		}
	}
	st, err := n.client.Status(ctx)
	if err != nil {
		return status{}, err
	}
	if login && (st.BackendState == "NeedsLogin" || st.BackendState == "Stopped") && st.AuthURL == "" {
		if _, err := n.client.EditPrefs(ctx, &ipn.MaskedPrefs{Prefs: ipn.Prefs{WantRunning: true}, WantRunningSet: true}); err != nil {
			return status{}, err
		}
		if err := n.client.StartLoginInteractive(ctx); err != nil {
			return status{}, err
		}
	}
	if st.BackendState == "Running" && st.Self != nil && st.Self.ID != "" && st.Self.ID != n.self {
		saved, err := n.server.Store.ReadState(exitKey(st.Self.ID))
		if err != nil && !errors.Is(err, ipn.ErrStateNotExist) {
			return status{}, err
		}
		n.self, n.exit = st.Self.ID, tailcfg.StableNodeID(saved)
	}
	s := describe(st, n.exit)
	if s.State == "Running" && s.available(n.exit) && (st.ExitNodeStatus == nil || st.ExitNodeStatus.ID != n.exit) {
		if err := n.apply(ctx, n.exit); err != nil {
			return status{}, err
		}
	}
	if login {
		s.AuthURL = st.AuthURL
	}
	return s, nil
}

func (n *node) selectExit(ctx context.Context, id tailcfg.StableNodeID) error {
	if err := n.apply(ctx, id); err != nil {
		return err
	}
	if err := n.server.Store.WriteState(exitKey(n.self), []byte(id)); err != nil {
		n.exit = ""
		return err
	}
	n.exit = id
	return nil
}

func (n *node) logout(ctx context.Context) error {
	if n.client == nil {
		return nil
	}
	n.exit = ""
	if n.self != "" {
		if err := n.server.Store.WriteState(exitKey(n.self), nil); err != nil {
			return err
		}
	}
	n.self = ""
	return n.client.Logout(ctx)
}

var errBlocked = errors.New("no usable Tailscale exit route")

func (n *node) dial(ctx context.Context, target string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(target)
	if err != nil || host == "" {
		return nil, errBlocked
	}
	p, err := strconv.ParseUint(port, 10, 16)
	if err != nil || p == 0 {
		return nil, errBlocked
	}
	sys := n.server.Sys()
	if _, err := netip.ParseAddr(host); err != nil {
		name, err := dnsname.ToFQDN(host)
		if err != nil || !sys.DNSManager.Get().Resolver().HasConfiguredRouteFor(name) {
			return nil, errBlocked
		}
		host = name.WithTrailingDot()
	}
	ips, err := n.server.LookupIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	d := sys.Dialer.Get()
	var targets []netip.AddrPort
	for _, ip := range ips {
		ip = ip.Unmap()
		if ip.Zone() == "" && ip.IsGlobalUnicast() && !ip.IsPrivate() && !tsaddr.IsTailscaleIP(ip) && d.UseNetstackForIP(ip) {
			targets = append(targets, netip.AddrPortFrom(ip, uint16(p)))
		}
	}
	if len(targets) == 0 {
		return nil, errBlocked
	}
	// Server.Dial can fall back to the host if the route disappears after lookup.
	return netx.RaceDial(ctx, targets, func(ctx context.Context, _, addr string) (net.Conn, error) {
		return d.NetstackDialTCP(ctx, netip.MustParseAddrPort(addr))
	}, 300*time.Millisecond)
}
