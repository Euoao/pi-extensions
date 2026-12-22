package main

import (
	"context"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnlocal"
	"tailscale.com/net/netns"
	"tailscale.com/net/tsaddr"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
	"tailscale.com/util/must"
)

// The original Pi route and both test exits end at different local TLS servers.
func model(t *testing.T, name string) *httptest.Server {
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/responses" || r.Method != "POST" {
			http.Error(w, "unexpected request", 404)
			return
		}
		io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, `data: {"type":"response.output_item.added","output_index":0,"item":{"type":"message","role":"assistant","id":"msg_mock","content":[]}}

data: {"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":%q}

data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","role":"assistant","id":"msg_mock","content":[{"type":"output_text","text":%q}]}}

data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}

`, name, name)
	}))
	t.Cleanup(s.Close)
	return s
}

func relay(in net.Conn, addr string) {
	defer in.Close()
	out, err := net.DialTimeout("tcp", addr, time.Second)
	if err != nil {
		return
	}
	defer out.Close()
	go func() { io.Copy(out, in); out.Close() }()
	io.Copy(in, out)
}

func testNetwork(t *testing.T, auth bool) *testcontrol.Server {
	for _, k := range []string{"TS_AUTHKEY", "TS_CLIENT_SECRET", "TS_CLIENT_ID", "TS_ID_TOKEN", "TS_AUDIENCE"} {
		t.Setenv(k, "")
	}
	netns.SetEnabled(false)
	t.Cleanup(func() { netns.SetEnabled(true) })
	control := &testcontrol.Server{
		DERPMap:   integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1"),
		AllOnline: true, RequireAuth: auth, MagicDNSDomain: "mock.ts.net", Logf: logger.Discard,
	}
	control.HTTPTestServer = httptest.NewServer(control)
	t.Cleanup(control.HTTPTestServer.Close)
	return control
}

func TestLoginAndRestart(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	control := testNetwork(t, true)
	dir := t.TempDir()
	start := func(hostname string) *node {
		n := &node{server: &tsnet.Server{Dir: dir, Hostname: hostname, ControlURL: control.HTTPTestServer.URL, UserLogf: logger.Discard}}
		t.Cleanup(func() { n.server.Close() })
		must.Do(n.start())
		return n
	}
	n := start("pi-agent") // Existing identity from before host-based naming.
	login := func() {
		t.Helper()
		s := must.Get(n.snapshot(ctx, true))
		if s.AuthURL == "" || must.Get(n.snapshot(ctx, false)).AuthURL != "" || !control.CompleteAuth(s.AuthURL) {
			t.Fatal("login URL missing or disclosed by /status")
		}
		must.Get(n.server.Up(ctx))
	}
	login()
	defaults := settings{AcceptDNS: true, ShieldsUp: true}
	if s := must.Get(n.snapshot(ctx, false)); s.Settings == nil || *s.Settings != defaults {
		t.Fatalf("unexpected defaults: %+v", s.Settings)
	}
	if n.configure(ctx, "unknown", "on") == nil || n.configure(ctx, "shields-up", "invalid") == nil {
		t.Fatal("accepted invalid setting")
	}
	must.Do(n.configure(ctx, "accept-dns", "off"))
	must.Do(n.configure(ctx, "shields-up", "off"))
	must.Do(n.configure(ctx, "exit-node-allow-lan-access", "on"))
	id := n.self
	must.Do(n.server.Store.WriteState(exitKey(id), []byte("offline-exit")))
	must.Do(n.server.Close())
	n = start(nodeHostname("Work_PC.example.com"))
	must.Get(n.server.Up(ctx))
	if got := must.Get(n.client.GetPrefs(ctx)).Hostname; got != "pi-work-pc" {
		t.Fatalf("hostname after restart: %q", got)
	}
	s := must.Get(n.snapshot(ctx, false))
	if id == "" || n.self != id || s.Exit != "offline-exit" || s.Ready {
		t.Fatalf("did not restore the same identity with its unavailable exit: %+v", s)
	}
	if s.Settings == nil || *s.Settings != (settings{AllowLAN: true}) {
		t.Fatalf("settings lost on restart: %+v", s.Settings)
	}
	if prefs := must.Get(n.client.GetPrefs(ctx)); prefs.ShieldsUp || prefs.CorpDNS || prefs.ExitNodeAllowLANAccess {
		t.Fatal("unexpected effective preferences without an active exit")
	}
	must.Do(n.logout(ctx))
	login()
	if s := must.Get(n.snapshot(ctx, false)); s.Exit != "" || s.Ready || s.Settings == nil || *s.Settings != defaults {
		t.Fatal("restored exit from previous login")
	}
}

// Mock DNS on the receiving exit, not on Pi. The test binary never asks the OS resolver.
func init() {
	ipnlocal.RegisterPeerAPIHandler("/", func(h ipnlocal.PeerAPIHandler, w http.ResponseWriter, r *http.Request) {
		var msg dnsmessage.Message
		if r.URL.Path != "/dns-query" || msg.Unpack(must.Get(io.ReadAll(r.Body))) != nil || len(msg.Questions) != 1 {
			http.Error(w, "bad DNS request", 400)
			return
		}
		q := msg.Questions[0]
		msg.Response, msg.RecursionAvailable = true, true
		var ip [4]byte
		switch q.Name.String() {
		case "model.example.com.":
			ip = [4]byte{203, 0, 113, 42}
		case "private.example.com.":
			ip = [4]byte{10, 1, 0, 9}
		case "office.example.com.":
			if h.Self().Hostinfo().Hostname() == "london" {
				ip = [4]byte{10, 242, 0, 9}
			}
		}
		if ip == [4]byte{} {
			msg.RCode = dnsmessage.RCodeNameError
		} else if q.Type == dnsmessage.TypeA {
			msg.Answers = []dnsmessage.Resource{{Header: dnsmessage.ResourceHeader{Name: q.Name, Class: q.Class}, Body: &dnsmessage.AResource{A: ip}}}
		}
		w.Header().Set("Content-Type", "application/dns-message")
		w.Write(must.Get(msg.Pack()))
	})
}

func TestPiExit(t *testing.T) {
	if _, err := exec.LookPath("pi"); err != nil {
		if os.Getenv("CI") != "" {
			t.Fatal("Pi CLI is required in CI:", err)
		}
		t.Skip("requires Pi CLI")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	control := testNetwork(t, false)
	start := func(name string) *tsnet.Server {
		s := &tsnet.Server{Dir: t.TempDir(), Hostname: name, ControlURL: control.HTTPTestServer.URL, UserLogf: logger.Discard}
		t.Cleanup(func() { s.Close() })
		return s
	}
	for _, name := range []string{"tokyo", "london"} {
		exit := start(name)
		st := must.Get(exit.Up(ctx))
		addr := model(t, name).Listener.Addr().String()
		exit.RegisterFallbackTCPHandler(func(src, dst netip.AddrPort) (func(net.Conn), bool) {
			if !tsaddr.IsTailscaleIP(src.Addr()) {
				return nil, true
			}
			if dst.String() == "203.0.113.42:443" || (name == "london" && dst.String() == "10.242.0.9:443") {
				return func(c net.Conn) { relay(c, addr) }, true
			}
			return nil, true
		})
		lc := must.Get(exit.LocalClient())
		routes := tsaddr.ExitRoutes()
		if name == "tokyo" {
			// A different exit's subnet must not authorize private.example.com via London.
			routes = append(routes, netip.MustParsePrefix("10.1.0.0/24"))
		} else {
			routes = append(routes, netip.MustParsePrefix("10.242.0.0/16"))
		}
		must.Get(lc.EditPrefs(ctx, &ipn.MaskedPrefs{Prefs: ipn.Prefs{AdvertiseRoutes: routes}, AdvertiseRoutesSet: true}))
		control.SetSubnetRoutes(st.Self.PublicKey, routes)
	}
	n := &node{server: start(nodeHostname("laptop"))}
	must.Get(n.server.Up(ctx))
	if err := n.start(); err != nil {
		t.Fatal(err)
	}
	for _, exit := range must.Get(n.snapshot(ctx, false)).Exits {
		if exit.Name == "london" {
			must.Do(n.selectExit(ctx, exit.ID))
		}
	}
	must.Do(n.configure(ctx, "accept-dns", "off"))
	must.Do(n.configure(ctx, "exit-node-allow-lan-access", "on"))
	if prefs := must.Get(n.client.GetPrefs(ctx)); !prefs.ShieldsUp || prefs.CorpDNS || !prefs.ExitNodeAllowLANAccess {
		t.Fatal("settings did not reach tsnet")
	}
	s := must.Get(n.snapshot(ctx, false))
	ips := must.Get(n.resolve(ctx, "office.example.com", s))
	if len(ips) != 1 || ips[0].String() != "10.242.0.9" {
		t.Fatalf("exit DNS: %v", ips)
	}
	s.exitDNS = ""
	if _, err := n.resolve(ctx, "localhost", s); err == nil {
		t.Fatal("fell back to the host resolver without exit DNS")
	}
	must.Do(n.configure(ctx, "exit-node-allow-lan-access", "off"))
	must.Do(n.configure(ctx, "accept-dns", "on"))
	must.Do(n.selectExit(ctx, ""))
	home := t.TempDir()
	dir := filepath.Join(home, "pi-tailscale")
	must.Do(os.Mkdir(dir, 0700))
	ln := must.Get(net.Listen("unix", filepath.Join(dir, "daemon.sock")))
	done := make(chan error, 1)
	go func() { done <- serve(ctx, ln, n, time.Minute) }()
	defer func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	direct := model(t, "original")
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "CONNECT" || r.RequestURI != "model.example.com:443" {
			http.Error(w, "unexpected target", 403)
			return
		}
		in, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			return
		}
		io.WriteString(in, "HTTP/1.1 200 OK\r\n\r\n")
		relay(in, direct.Listener.Addr().String())
	}))
	defer proxy.Close()
	cert := filepath.Join(home, "cert.pem")
	must.Do(os.WriteFile(cert, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: direct.Certificate().Raw}), 0600))
	cmd := exec.CommandContext(ctx, "node", "../test/pi-rpc.mjs", home, coreVersion)
	cmd.Env = []string{"HOME=" + home, "PATH=" + os.Getenv("PATH"), "HTTPS_PROXY=" + proxy.URL, "NODE_EXTRA_CA_CERTS=" + cert}
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Pi integration: %v\n%s", err, out)
	}
}
