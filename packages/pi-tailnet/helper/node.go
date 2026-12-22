package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/dns/dnsmessage"
	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/netx"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/types/views"
	"tailscale.com/util/dnsname"
)

type device struct {
	ID     tailcfg.StableNodeID `json:"id"`
	Name   string               `json:"name"`
	IP     string               `json:"ip"`
	OS     string               `json:"os"`
	Online bool                 `json:"online"`
	Exit   bool                 `json:"exit"`
}

func deviceInfo(p *ipnstate.PeerStatus) device {
	name, _, _ := strings.Cut(p.DNSName, ".")
	if name == "" {
		name = p.HostName
	}
	d := device{ID: p.ID, Name: name, OS: p.OS, Online: p.Online && !p.Expired, Exit: p.ExitNodeOption}
	if len(p.TailscaleIPs) > 0 {
		d.IP = p.TailscaleIPs[0].String()
	}
	return d
}

type status struct {
	Version  string               `json:"version"`
	Protocol int                  `json:"protocol"`
	State    string               `json:"state"`
	IP       string               `json:"ip"`
	Exit     tailcfg.StableNodeID `json:"exit"`
	Exits    []device             `json:"exits"`
	Hostname string               `json:"hostname,omitempty"`
	Tailnet  string               `json:"tailnet,omitempty"`
	Online   int                  `json:"online"`
	Devices  []device             `json:"devices,omitempty"`
	Settings *settings            `json:"settings,omitempty"`
	Ready    bool                 `json:"ready"`
	Clients  int                  `json:"clients"`
	AuthURL  string               `json:"authURL,omitempty"`
	Subnets  int                  `json:"subnets"`
	Logs     []string             `json:"logs,omitempty"`
	exitDNS  string
	routes   []netip.Prefix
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
	s := status{State: st.BackendState, Exit: selected, Exits: []device{}}
	if st.Self != nil {
		s.Hostname = deviceInfo(st.Self).Name
	}
	if st.CurrentTailnet != nil {
		s.Tailnet = st.CurrentTailnet.MagicDNSSuffix
	}
	if len(st.TailscaleIPs) != 0 {
		s.IP = st.TailscaleIPs[0].String()
	}
	for _, p := range st.Peer {
		// A default route is not permission to access a private subnet.
		if p.ID == selected && p.PrimaryRoutes != nil && p.AllowedIPs != nil {
			for _, route := range p.PrimaryRoutes.All() {
				if route.Bits() > 0 && views.SliceContains(*p.AllowedIPs, route) {
					s.routes = append(s.routes, route)
				}
			}
		}
		if p.Online && !p.Expired {
			s.Online++
		}
		if p.ExitNodeOption && p.ID != "" {
			s.Exits = append(s.Exits, deviceInfo(p))
			if p.ID == selected && len(p.PeerAPIURL) > 0 {
				s.exitDNS = p.PeerAPIURL[0] + "/dns-query"
			}
		}
	}
	s.Subnets = len(s.routes)
	exit := st.ExitNodeStatus
	s.Ready = s.State == "Running" && exit != nil && exit.ID == selected && exit.Online && s.available(selected)
	return s
}

type node struct {
	server *tsnet.Server
	client *local.Client
	self   tailcfg.StableNodeID
	exit   tailcfg.StableNodeID
	prefs  settings
}

func (n *node) start() error {
	lc, err := n.server.LocalClient()
	if err != nil {
		return err
	}
	// tsnet starts with fresh preferences; protect incoming traffic before the first status poll.
	if _, err := lc.EditPrefs(context.Background(), &ipn.MaskedPrefs{Prefs: ipn.Prefs{ShieldsUp: true}, ShieldsUpSet: true}); err != nil {
		return err
	}
	n.client = lc
	return nil
}

type settings struct {
	AcceptDNS bool `json:"accept-dns"`
	ShieldsUp bool `json:"shields-up"`
	AllowLAN  bool `json:"exit-node-allow-lan-access"`
}

func settingsKey(self tailcfg.StableNodeID) ipn.StateKey { return ipn.StateKey("pi-settings:" + self) }

func (n *node) apply(ctx context.Context, id tailcfg.StableNodeID, prefs settings) error {
	_, err := n.client.EditPrefs(ctx, &ipn.MaskedPrefs{
		Prefs: ipn.Prefs{ExitNodeID: id, RouteAll: id != "", ShieldsUp: prefs.ShieldsUp,
			CorpDNS: prefs.AcceptDNS, ExitNodeAllowLANAccess: id != "" && prefs.AllowLAN},
		ExitNodeIDSet: true, ShieldsUpSet: true, RouteAllSet: true, CorpDNSSet: true, ExitNodeAllowLANAccessSet: true,
	})
	return err
}

func (n *node) configure(ctx context.Context, key, value string) error {
	if n.self == "" || (value != "on" && value != "off") {
		return errors.New("expected an active device and on or off")
	}
	next := n.prefs
	switch key {
	case "accept-dns":
		next.AcceptDNS = value == "on"
	case "shields-up":
		next.ShieldsUp = value == "on"
	case "exit-node-allow-lan-access":
		next.AllowLAN = value == "on"
	default:
		return errors.New("unknown network setting")
	}
	if next == n.prefs {
		return nil
	}
	data, err := json.Marshal(next)
	if err != nil {
		return err
	}
	if err := n.apply(ctx, n.exit, next); err != nil {
		return err
	}
	if err := n.server.Store.WriteState(settingsKey(n.self), data); err != nil {
		return errors.Join(err, n.apply(ctx, n.exit, n.prefs))
	}
	n.prefs = next
	return nil
}

// Keep the original per-device exit key so existing installations retain their choice.
func exitKey(self tailcfg.StableNodeID) ipn.StateKey { return ipn.StateKey("pi-exit:" + self) }

func (n *node) snapshot(ctx context.Context, login bool) (status, error) {
	if n.client == nil {
		if !login {
			return status{State: "NeedsLogin", Exits: []device{}}, nil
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
		// Logout replaces the entire profile, including the coordination server and hostname.
		prefs, err := n.client.GetPrefs(ctx)
		if err != nil {
			return status{}, err
		}
		if !prefs.WantRunning || prefs.Hostname != n.server.Hostname {
			prefs = ipn.NewPrefs()
			prefs.Hostname, prefs.ControlURL = n.server.Hostname, n.server.ControlURL
			prefs.WantRunning, prefs.ShieldsUp = true, true
			if err := n.client.Start(ctx, ipn.Options{UpdatePrefs: prefs}); err != nil {
				return status{}, err
			}
		}
		if err := n.client.StartLoginInteractive(ctx); err != nil {
			return status{}, err
		}
		// Poll the existing attempt; restarting interactive login can cancel a slow registration.
		for st.AuthURL == "" && st.BackendState != "Running" && st.BackendState != "NeedsMachineAuth" {
			select {
			case <-ctx.Done():
				return status{}, errors.New("sign-in timed out; retry /ts login")
			case <-time.After(200 * time.Millisecond):
			}
			st, err = n.client.Status(ctx)
			if err != nil {
				return status{}, err
			}
		}
	}
	if st.BackendState == "Running" && st.Self != nil && st.Self.ID != "" && st.Self.ID != n.self {
		saved, err := n.server.Store.ReadState(exitKey(st.Self.ID))
		if err != nil && !errors.Is(err, ipn.ErrStateNotExist) {
			return status{}, err
		}
		prefs := settings{AcceptDNS: true, ShieldsUp: true}
		data, err := n.server.Store.ReadState(settingsKey(st.Self.ID))
		if err == nil {
			if err := json.Unmarshal(data, &prefs); err != nil {
				return status{}, err
			}
		} else if !errors.Is(err, ipn.ErrStateNotExist) {
			return status{}, err
		}
		if err := n.apply(ctx, "", prefs); err != nil {
			return status{}, err
		}
		n.self, n.exit, n.prefs = st.Self.ID, tailcfg.StableNodeID(saved), prefs
	}
	s := describe(st, n.exit)
	if s.State == "Running" && s.available(n.exit) && (st.ExitNodeStatus == nil || st.ExitNodeStatus.ID != n.exit) {
		if err := n.apply(ctx, n.exit, n.prefs); err != nil {
			return status{}, err
		}
		st, err = n.client.Status(ctx)
		if err != nil {
			return status{}, err
		}
		s = describe(st, n.exit)
	}
	if s.State == "Running" && n.self != "" {
		prefs := n.prefs // Immutable snapshot: dials run outside the daemon lock.
		s.Settings = &prefs
	}
	if login {
		s.AuthURL = st.AuthURL
	}
	return s, nil
}

func (n *node) selectExit(ctx context.Context, id tailcfg.StableNodeID) error {
	if err := n.apply(ctx, id, n.prefs); err != nil {
		return err
	}
	var saved []byte // nil removes the saved exit when the user chooses None.
	if id != "" {
		saved = []byte(id)
	}
	if err := n.server.Store.WriteState(exitKey(n.self), saved); err != nil {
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
		if err := n.server.Store.WriteState(settingsKey(n.self), nil); err != nil {
			return err
		}
		if err := n.server.Store.WriteState(exitKey(n.self), nil); err != nil {
			return err
		}
	}
	n.self = ""
	return n.client.Logout(ctx)
}

var errBlocked = errors.New("exit not ready or changed")
var errNonPublic = errors.New("no approved subnet on selected exit")

func (n *node) resolve(ctx context.Context, host string, s status) ([]netip.Addr, error) {
	if ip, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{ip}, nil
	}
	name, err := dnsname.ToFQDN(host)
	if err != nil {
		return nil, errors.New("DNS: invalid hostname")
	}
	if !s.Settings.AcceptDNS && s.exitDNS == "" {
		return nil, errors.New("DNS: selected exit has no DNS proxy")
	}
	if s.Settings.AcceptDNS && !n.server.Sys().DNSManager.Get().Resolver().HasConfiguredRouteFor(name) {
		return nil, errors.New("DNS: no configured route")
	}
	// Unlike Server.LookupIP, QueryDNS never retries via Pi's host resolver.
	var ips []netip.Addr
	failure := errors.New("DNS: no A or AAAA records")
	for _, family := range []string{"A", "AAAA"} {
		var wire []byte
		kind := dnsmessage.TypeA
		if family == "AAAA" {
			kind = dnsmessage.TypeAAAA
		}
		if s.Settings.AcceptDNS {
			wire, _, err = n.client.QueryDNS(ctx, name.WithTrailingDot(), family)
		} else {
			wire, err = n.queryExitDNS(ctx, s.exitDNS, name, kind)
		}
		var msg dnsmessage.Message
		if err != nil || msg.Unpack(wire) != nil || !msg.Response || msg.Truncated {
			failure = errors.New("DNS: query failed or invalid response")
			continue
		}
		if len(msg.Questions) != 1 || msg.Questions[0].Type != kind || !strings.EqualFold(msg.Questions[0].Name.String(), name.WithTrailingDot()) {
			failure = errors.New("DNS: mismatched question")
			continue
		}
		if msg.RCode != dnsmessage.RCodeSuccess {
			failure = fmt.Errorf("DNS: %s", msg.RCode)
			continue
		}
		for _, rr := range msg.Answers {
			switch data := rr.Body.(type) {
			case *dnsmessage.AResource:
				ips = append(ips, netip.AddrFrom4(data.A))
			case *dnsmessage.AAAAResource:
				ips = append(ips, netip.AddrFrom16(data.AAAA))
			}
		}
	}
	if len(ips) == 0 {
		return nil, failure
	}
	return ips, nil
}

func hasSubnetRoute(routes []netip.Prefix, ip netip.Addr) bool {
	for _, route := range routes {
		if route.Bits() > 0 && route.Contains(ip) {
			return true
		}
	}
	return false
}

func (n *node) dial(ctx context.Context, target string, s status) (net.Conn, error) {
	host, port, err := net.SplitHostPort(target)
	if err != nil || host == "" {
		return nil, errBlocked
	}
	p, err := strconv.ParseUint(port, 10, 16)
	if err != nil || p == 0 {
		return nil, errBlocked
	}
	d := n.server.Sys().Dialer.Get()
	var targets []netip.AddrPort
	ips, err := n.resolve(ctx, host, s)
	if err != nil {
		return nil, err
	}
	var denied netip.Addr
	for _, ip := range ips {
		ip = ip.Unmap()
		if ip.Zone() != "" || !ip.IsGlobalUnicast() {
			continue
		}
		if ip.IsPrivate() && !hasSubnetRoute(s.routes, ip) {
			// DNS answers must never be able to opt a request into direct LAN access.
			if s.Settings.AllowLAN && net.ParseIP(host) != nil && onLocalLAN(ip) {
				return dialLAN(ctx, netip.AddrPortFrom(ip, uint16(p)))
			}
			denied = ip
			continue
		}
		if d.UseNetstackForIP(ip) {
			targets = append(targets, netip.AddrPortFrom(ip, uint16(p)))
		}
	}
	if len(targets) == 0 {
		if denied.IsValid() {
			return nil, fmt.Errorf("route: %s: %w", denied, errNonPublic)
		}
		return nil, fmt.Errorf("route: %s: no usable netstack route", ips[0])
	}
	// Server.Dial can fall back to the host if the route disappears after lookup.
	conn, err := netx.RaceDial(ctx, targets, func(ctx context.Context, _, addr string) (net.Conn, error) {
		return d.NetstackDialTCP(ctx, netip.MustParseAddrPort(addr))
	}, 300*time.Millisecond)
	if err != nil {
		return nil, fmt.Errorf("TCP: %s: %w", targets[0], err)
	}
	return conn, nil
}
