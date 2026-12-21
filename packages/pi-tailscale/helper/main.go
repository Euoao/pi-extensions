package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/types/logger"
)

func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: pi-tailscale <private-state-directory>")
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	if err := run(ctx, os.Args[1], time.Minute); err != nil {
		log.Fatal(err)
	}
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
	defer ln.Close()
	if err := os.Chmod(path, 0600); err != nil {
		return err
	}
	n := &node{server: &tsnet.Server{Dir: dir, Hostname: "pi-agent", UserLogf: logger.Discard}}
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
	mu      sync.Mutex
	node    *node
	clients map[net.Conn]bool
	tunnels map[net.Conn]bool
	epoch   int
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
			if state == http.StateClosed {
				d.mu.Lock()
				defer d.mu.Unlock()
				if d.clients[c] {
					delete(d.clients, c)
					if len(d.clients) == 0 {
						shutdown.Reset(idle)
					}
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
	s, err := d.control(ctx, r.URL.Path, tailcfg.StableNodeID(r.URL.Query().Get("id")))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(s)
}

func (d *daemon) control(ctx context.Context, path string, id tailcfg.StableNodeID) (status, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.clients[ctx.Value(connKey{}).(net.Conn)] = true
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
	case "/exit", "/exit/clear":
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

func (d *daemon) open(ctx context.Context, target string) (net.Conn, error) {
	d.mu.Lock()
	s, err := d.node.snapshot(ctx, false)
	if err != nil || !s.Ready {
		d.invalidate()
		d.mu.Unlock()
		return nil, errBlocked
	}
	epoch := d.epoch
	d.mu.Unlock()
	conn, err := d.node.dial(ctx, target)
	if err != nil {
		return nil, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	// Selection or authorization may have changed during DNS and the TCP handshake.
	s, err = d.node.snapshot(ctx, false)
	if err != nil || !s.Ready || epoch != d.epoch {
		conn.Close()
		return nil, errBlocked
	}
	d.tunnels[conn] = true
	return conn, nil
}

func (d *daemon) connect(ctx context.Context, w http.ResponseWriter, r *http.Request) {
	out, err := d.open(ctx, r.RequestURI)
	if err != nil {
		http.Error(w, "Tailscale exit unavailable", http.StatusBadGateway)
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
