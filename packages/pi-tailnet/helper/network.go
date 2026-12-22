package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"

	"golang.org/x/net/dns/dnsmessage"
	"tailscale.com/net/netmon"
	"tailscale.com/net/tsaddr"
	"tailscale.com/util/dnsname"
)

// With CorpDNS disabled, QueryDNS has no upstreams. Ask only the selected
// exit's PeerAPI over netstack; never resolve the destination on the host.
func (n *node) queryExitDNS(ctx context.Context, endpoint string, name dnsname.FQDN, kind dnsmessage.Type) ([]byte, error) {
	qname, err := dnsmessage.NewName(name.WithTrailingDot())
	if err != nil {
		return nil, err
	}
	q := dnsmessage.Message{Header: dnsmessage.Header{RecursionDesired: true}, Questions: []dnsmessage.Question{
		{Name: qname, Type: kind, Class: dnsmessage.ClassINET},
	}}
	wire, err := q.Pack()
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(wire))
	if err != nil {
		return nil, err
	}
	peer, err := netip.ParseAddrPort(req.URL.Host)
	d := n.server.Sys().Dialer.Get()
	if err != nil || !tsaddr.IsTailscaleIP(peer.Addr()) || !d.UseNetstackForIP(peer.Addr()) {
		return nil, errBlocked
	}
	req.Header.Set("Content-Type", "application/dns-message")
	// RoundTrip does not follow redirects. The address comes from the peer snapshot.
	transport := http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return d.NetstackDialTCP(ctx, peer)
	}}
	res, err := transport.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || res.Header.Get("Content-Type") != "application/dns-message" {
		return nil, errors.New("invalid exit DNS response")
	}
	return io.ReadAll(http.MaxBytesReader(nil, res.Body, 65535))
}

func onLocalLAN(ip netip.Addr) bool {
	interfaces, err := netmon.GetInterfaceList()
	return err == nil && localAddress(interfaces, ip)
}

func localAddress(interfaces netmon.InterfaceList, ip netip.Addr) bool {
	if !ip.IsPrivate() || tsaddr.IsTailscaleIP(ip) {
		return false
	}
	var local, self bool
	err := interfaces.ForeachInterfaceAddress(func(iface netmon.Interface, prefix netip.Prefix) {
		addr := prefix.Addr()
		if addr == ip {
			self = true
		}
		if iface.IsUp() && !iface.IsLoopback() && addr.IsPrivate() && !tsaddr.IsTailscaleIP(addr) && prefix.Bits() > 0 && prefix.Contains(ip) {
			local = true
		}
	})
	return err == nil && local && !self
}

type lanConn struct{ net.Conn }

func dialLAN(ctx context.Context, target netip.AddrPort) (net.Conn, error) {
	conn, err := new(net.Dialer).DialContext(ctx, "tcp", target.String())
	if err != nil {
		return nil, fmt.Errorf("LAN TCP: %w", err)
	}
	return &lanConn{conn}, nil
}
