package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
)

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

func TestPrivateDirectory(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := run(context.Background(), dir, 10*time.Millisecond); err == nil {
		t.Fatal("accepted public directory")
	}
}
