package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/types/logger"
	"tailscale.com/util/dnsname"
)

var coreVersion = "0.0.1"

const protocol = 1

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Printf(`{"version":%q,"protocol":%d}`, coreVersion, protocol)
		return
	}
	if len(os.Args) != 2 {
		log.Fatal("usage: pi-tailscale <private-state-directory>")
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	if err := run(ctx, os.Args[1], time.Minute); err != nil {
		log.Fatal(err)
	}
}

func nodeHostname(host string) string {
	// Keep the local DNS suffix out of the name advertised to the tailnet.
	name := dnsname.SanitizeLabel("pi-" + dnsname.FirstLabel(host))
	if name == "pi" {
		return "pi-agent"
	}
	return name
}

func run(ctx context.Context, dir string, idle time.Duration) error {
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode().Perm()&0077 != 0 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Getuid()) {
		return errors.New("expected a private directory owned by the current user")
	}
	lock, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer lock.Close()
	// Simultaneous Pi launches can spawn several candidates. Only one may touch state.
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil
		}
		return err
	}
	path := filepath.Join(dir, "daemon.sock")
	if fi, err := os.Lstat(path); err == nil && fi.Mode()&os.ModeSocket != 0 {
		if err := os.Remove(path); err != nil {
			return err
		}
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	// Keep the socket path until tsnet has released the identity for the next binary.
	ln.(*net.UnixListener).SetUnlinkOnClose(false)
	defer os.Remove(path)
	defer ln.Close()
	if err := os.Chmod(path, 0600); err != nil {
		return err
	}
	host, _ := os.Hostname()
	n := &node{server: &tsnet.Server{Dir: dir, Hostname: nodeHostname(host), UserLogf: logger.Discard}}
	defer func() {
		if n.client != nil {
			n.server.Close()
		}
	}()
	// A fresh installation makes no Tailscale requests until /ts login.
	if _, err := os.Stat(filepath.Join(dir, "tailscaled.state")); err == nil {
		if err := n.start(); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	return serve(ctx, ln, n, idle)
}

type connKey struct{}

type daemon struct {
	mu       sync.Mutex
	node     *node
	clients  map[net.Conn]bool
	tunnels  map[net.Conn]bool
	epoch    int
	logs     []string
	opening  int
	stopping net.Conn
}

func serve(ctx context.Context, ln net.Listener, n *node, idle time.Duration) error {
	d := &daemon{node: n, clients: make(map[net.Conn]bool), tunnels: make(map[net.Conn]bool)}
	// Each Pi holds one keep-alive control connection. CONNECT sockets aren't leases.
	shutdown := time.AfterFunc(idle, func() {
		d.mu.Lock()
		defer d.mu.Unlock()
		if len(d.clients) == 0 {
			ln.Close()
		}
	})
	defer shutdown.Stop()
	srv := &http.Server{
		Handler: d, ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 8192,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return context.WithValue(ctx, connKey{}, c)
		},
		ConnState: func(c net.Conn, state http.ConnState) {
			if state != http.StateClosed && state != http.StateIdle {
				return
			}
			d.mu.Lock()
			defer d.mu.Unlock()
			if c == d.stopping {
				// Wait until net/http has flushed the /stop response.
				ln.Close()
			}
			if state == http.StateClosed && d.clients[c] {
				delete(d.clients, c)
				if len(d.clients) == 0 {
					shutdown.Reset(idle)
				}
			}
		},
	}
	stop := context.AfterFunc(ctx, func() { ln.Close() })
	defer stop()
	err := srv.Serve(ln)
	srv.Close()
	d.mu.Lock()
	d.invalidate()
	d.mu.Unlock()
	if errors.Is(err, net.ErrClosed) {
		return nil
	}
	return err
}

func (d *daemon) invalidate() {
	d.epoch++
	for c := range d.tunnels {
		c.Close()
		delete(d.tunnels, c)
	}
}

func (d *daemon) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if r.Method == http.MethodConnect {
		d.connect(ctx, w, r)
		return
	}
	if r.Method != http.MethodPost || r.ContentLength != 0 {
		http.Error(w, "expected empty POST", http.StatusBadRequest)
		return
	}
	arg := r.URL.Query().Get("id")
	if r.URL.Path == "/settings" {
		arg = r.URL.Query().Get("setting")
	}
	s, err := d.control(ctx, r.URL.Path, arg)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	s.Version, s.Protocol = coreVersion, protocol
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(s)
}

func (d *daemon) control(ctx context.Context, path, arg string) (status, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.stopping != nil {
		return status{}, errors.New("daemon is stopping")
	}
	client := ctx.Value(connKey{}).(net.Conn)
	d.clients[client] = true
	if path == "/stop" {
		if len(d.clients) > 1 || d.opening != 0 || len(d.tunnels) != 0 {
			return status{}, errors.New("core busy: close other Pi clients and finish active tunnels first")
		}
		d.stopping = client
		return status{}, nil
	}
	if path == "/logs" {
		return status{Logs: slices.Clone(d.logs)}, nil
	}
	s, err := d.node.snapshot(ctx, path == "/login")
	if err != nil || !s.Ready {
		d.invalidate()
	}
	if err != nil {
		return status{}, err
	}
	switch path {
	case "/status", "/login":
		s.Clients = len(d.clients)
		return s, nil
	case "/devices":
		if s.State != "Running" {
			return status{}, errors.New("sign in with /ts login first")
		}
		st, err := d.node.client.Status(ctx)
		if err != nil {
			return status{}, err
		}
		for _, peer := range st.Peer {
			if peer.Online && !peer.Expired {
				s.Devices = append(s.Devices, deviceInfo(peer))
			}
		}
		s.Clients = len(d.clients)
		return s, nil
	case "/settings":
		key, value, ok := strings.Cut(arg, "=")
		if !ok || s.Settings == nil {
			return status{}, errors.New("expected a network setting on a signed-in node")
		}
		if err := d.node.configure(ctx, key, value); err != nil {
			return status{}, err
		}
		d.invalidate()
	case "/exit", "/exit/clear":
		id := tailcfg.StableNodeID(arg)
		if s.State != "Running" || (path == "/exit" && !s.available(id)) {
			return status{}, errors.New("exit node unavailable")
		}
		if path == "/exit/clear" {
			id = ""
		}
		d.invalidate()
		err = d.node.selectExit(ctx, id)
	case "/logout":
		d.invalidate()
		d.logs = nil
		err = d.node.logout(ctx)
	default:
		return status{}, errors.New("unknown command")
	}
	if err == nil {
		s, err = d.node.snapshot(ctx, false)
	}
	s.Clients = len(d.clients)
	return s, err
}

// Only log CONNECT metadata, never full request URIs, headers or login URLs. Caller holds d.mu.
func (d *daemon) record(start time.Time, exit tailcfg.StableNodeID, target string, conn net.Conn, err error) {
	host, _, _ := net.SplitHostPort(target)
	if dnsname.ValidHostname(host) != nil && net.ParseIP(host) == nil {
		host = "invalid-host"
	}
	result := fmt.Sprint(err)
	if conn != nil {
		result = "TCP connected: " + conn.RemoteAddr().String()
		if _, direct := conn.(*lanConn); direct {
			result = "LAN direct: " + conn.RemoteAddr().String()
		}
	}
	if len(d.logs) == 10 {
		d.logs = d.logs[1:]
	}
	d.logs = append(d.logs, fmt.Sprintf("%s exit=%s %s %s (%dms)", start.UTC().Format(time.RFC3339), exit, host, result, time.Since(start).Milliseconds()))
}

func (d *daemon) open(ctx context.Context, target string) (net.Conn, error) {
	start := time.Now()
	d.mu.Lock()
	if d.stopping != nil {
		d.mu.Unlock()
		return nil, errBlocked
	}
	s, err := d.node.snapshot(ctx, false)
	if err != nil || !s.Ready || s.Settings == nil {
		d.invalidate()
		d.record(start, s.Exit, target, nil, errBlocked)
		d.mu.Unlock()
		return nil, errBlocked
	}
	epoch := d.epoch
	d.opening++
	d.mu.Unlock()
	conn, err := d.node.dial(ctx, target, s)
	d.mu.Lock()
	d.opening--
	defer d.mu.Unlock()
	// Don't repopulate logs after logout, or reuse a connection after an exit change.
	if epoch != d.epoch {
		if conn != nil {
			conn.Close()
		}
		return nil, errBlocked
	}
	if err == nil {
		if current, e := d.node.snapshot(ctx, false); e != nil || !current.Ready {
			conn.Close()
			conn, err = nil, errBlocked
		} else {
			d.tunnels[conn] = true
		}
	}
	d.record(start, s.Exit, target, conn, err)
	return conn, err
}

func (d *daemon) connect(ctx context.Context, w http.ResponseWriter, r *http.Request) {
	out, err := d.open(ctx, r.RequestURI)
	if errors.Is(err, errNonPublic) {
		http.Error(w, "Private target requires an approved subnet route on the selected exit", http.StatusForbidden)
		return
	}
	if err != nil {
		http.Error(w, "Tailscale exit dial failed: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer func() {
		out.Close()
		d.mu.Lock()
		delete(d.tunnels, out)
		d.mu.Unlock()
	}()
	in, buf, err := w.(http.Hijacker).Hijack()
	if err != nil {
		return
	}
	defer in.Close()
	if _, err := io.WriteString(in, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	go func() {
		io.Copy(out, buf.Reader)
		out.Close()
	}()
	io.Copy(in, out)
}
