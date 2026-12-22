package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/netmon"
	"tailscale.com/types/key"
)

func TestNodeHostname(t *testing.T) {
	for host, want := range map[string]string{
		"drl-dz001250":          "pi-drl-dz001250",
		"":                      "pi-agent",
		strings.Repeat("a", 63): "pi-" + strings.Repeat("a", 60),
	} {
		if got := nodeHostname(host); got != want {
			t.Errorf("nodeHostname(%q) = %q, want %q", host, got, want)
		}
	}
}

func TestLocalLAN(t *testing.T) {
	iface := netmon.Interface{Interface: &net.Interface{Flags: net.FlagUp}, AltAddrs: []net.Addr{
		&net.IPNet{IP: net.IPv4(192, 168, 1, 10), Mask: net.CIDRMask(24, 32)},
	}}
	for addr, want := range map[string]bool{
		"192.168.1.11": true, "192.168.1.10": false, "192.168.2.11": false,
		"127.0.0.1": false, "169.254.169.254": false, "100.64.0.1": false, "8.8.8.8": false,
	} {
		if localAddress(netmon.InterfaceList{iface}, netip.MustParseAddr(addr)) != want {
			t.Errorf("unexpected LAN decision for %s", addr)
		}
	}
	iface.Flags = 0
	if localAddress(netmon.InterfaceList{iface}, netip.MustParseAddr("192.168.1.11")) {
		t.Fatal("accepted a down interface")
	}
}

func TestSubnetRouteExcludesExitDefaultRoutes(t *testing.T) {
	ip := netip.MustParseAddr("10.242.0.9")
	if hasSubnetRoute([]netip.Prefix{netip.MustParsePrefix("0.0.0.0/0"), netip.MustParsePrefix("::/0")}, ip) {
		t.Fatal("a private IP must not be treated as an explicit subnet route behind an exit node")
	}
	if !hasSubnetRoute([]netip.Prefix{netip.MustParsePrefix("10.242.0.0/24")}, ip) {
		t.Fatal("failed to recognize the selected tailnet subnet route")
	}
	if hasSubnetRoute([]netip.Prefix{netip.MustParsePrefix("10.242.0.0/25")}, netip.MustParseAddr("10.242.1.9")) {
		t.Fatal("accepted an IP outside the approved subnet")
	}
}

func TestTunnelLog(t *testing.T) {
	var d daemon
	for i := range 12 {
		d.record(time.Now(), "exit", fmt.Sprintf("host%d.example:443", i), nil, errBlocked)
	}
	d.record(time.Now(), "exit", "user:secret@host:443", nil, errBlocked)
	if len(d.logs) != 10 || !strings.Contains(d.logs[0], "host3.example") || strings.Contains(d.logs[9], "secret") {
		t.Fatalf("unexpected tunnel log: %v", d.logs)
	}
}

func TestExitReadiness(t *testing.T) {
	peer := &ipnstate.PeerStatus{ID: "a", DNSName: "tokyo.example.ts.net.", ExitNodeOption: true, Online: true}
	st := &ipnstate.Status{BackendState: "Running", Peer: map[key.NodePublic]*ipnstate.PeerStatus{{}: peer},
		ExitNodeStatus: &ipnstate.ExitNodeStatus{ID: "a", Online: true}}
	if s := describe(st, "a"); !s.Ready || len(s.Exits) != 1 || s.Exits[0].Name != "tokyo" {
		t.Fatal(s)
	}
	if describe(st, "b").Ready || describe(st, "").Ready {
		t.Fatal("accepted the wrong exit")
	}
	for _, field := range []*bool{&peer.Online, &peer.ExitNodeOption, &peer.Expired, &st.ExitNodeStatus.Online} {
		*field = !*field
		if describe(st, "a").Ready {
			t.Fatal("accepted an unavailable exit")
		}
		*field = !*field
	}
	st.BackendState = "Stopped"
	if describe(st, "a").Ready {
		t.Fatal("accepted stopped node")
	}
}

func TestSharedDaemon(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "daemon.sock")
	stale, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	stale.SetUnlinkOnClose(false)
	stale.Close()
	done := make(chan error, 2)
	for range 2 {
		go func() { done <- run(t.Context(), dir, 300*time.Millisecond) }()
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	connect := func() net.Conn {
		for range 100 {
			if c, err := net.Dial("unix", path); err == nil {
				c.SetDeadline(time.Now().Add(3 * time.Second))
				t.Cleanup(func() { c.Close() })
				return c
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("daemon did not listen")
		return nil
	}
	check := func(c net.Conn, request string, code, count int) {
		t.Helper()
		fmt.Fprintf(c, "%s HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n", request)
		res, err := http.ReadResponse(bufio.NewReader(c), nil)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != code {
			t.Fatalf("%s: %s", request, res.Status)
		}
		if count > 0 {
			var s status
			if err := json.NewDecoder(res.Body).Decode(&s); err != nil || s.Clients != count || s.Ready || s.State != "NeedsLogin" {
				t.Fatalf("status %+v, %v", s, err)
			}
		}
	}
	a, b := connect(), connect()
	check(a, "POST /status", 200, 1)
	check(b, "POST /status", 200, 2)
	check(a, "POST /stop", 400, 0)
	check(connect(), "CONNECT 203.0.113.42:443", 502, 0)
	check(a, "POST /exit?id=missing", 400, 0)
	a.Close()
	time.Sleep(400 * time.Millisecond)
	check(b, "POST /status", 200, 1)
	b.Close()
	select {
	case err := <-done:
		_, statErr := os.Stat(path)
		if err != nil || !os.IsNotExist(statErr) {
			t.Fatalf("idle exit: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("daemon did not stop after last Pi closed")
	}
}

func TestStopRequiresIdleCore(t *testing.T) {
	c, peer := net.Pipe()
	defer c.Close()
	defer peer.Close()
	ctx := context.WithValue(t.Context(), connKey{}, c)
	d := daemon{clients: map[net.Conn]bool{}, tunnels: map[net.Conn]bool{peer: true}}
	if _, err := d.control(ctx, "/stop", ""); err == nil {
		t.Fatal("stopped with a live tunnel")
	}
	delete(d.tunnels, peer)
	d.opening++
	if _, err := d.control(ctx, "/stop", ""); err == nil {
		t.Fatal("stopped during dial")
	}
	d.opening--
	if _, err := d.control(ctx, "/stop", ""); err != nil || d.stopping != c {
		t.Fatalf("idle stop: %v", err)
	}
}

func TestPrivateDirectory(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := run(context.Background(), dir, 10*time.Millisecond); err == nil {
		t.Fatal("accepted public directory")
	}
}
