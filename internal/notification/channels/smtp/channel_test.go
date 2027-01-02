package smtp

import (
	"bufio"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/notification/messages"
)

// shrinkSMTPTimeout makes deadline tests fast and restores the
// production value afterwards. Tests in this package must not run in
// parallel while it is shrunk.
func shrinkSMTPTimeout(t *testing.T) {
	t.Helper()
	original := smtpTimeout
	smtpTimeout = 200 * time.Millisecond
	t.Cleanup(func() { smtpTimeout = original })
}

// silentServer accepts TCP connections and never sends a byte, like
// the broken mail server in #13352.
func silentServer(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			t.Cleanup(func() { _ = conn.Close() })
		}
	}()
	return listener.Addr().String()
}

func TestInitChannelSilentServer(t *testing.T) {
	shrinkSMTPTimeout(t)
	for _, tlsRequired := range []bool{false, true} {
		start := time.Now()
		_, err := InitChannel(&Config{
			SMTP: SMTP{Host: silentServer(t)},
			Tls:  tlsRequired,
			From: "sender@example.com",
		})
		require.Error(t, err, "tls=%v", tlsRequired)
		assert.Less(t, time.Since(start), 5*time.Second,
			"tls=%v: a silent server must fail in bounded time", tlsRequired)
	}
}

// greetingThenStallServer completes the greeting and EHLO, then
// never answers MAIL FROM.
func greetingThenStallServer(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		_, _ = conn.Write([]byte("220 localhost ESMTP\r\n"))
		reader := bufio.NewReader(conn)
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				return
			}
			if strings.HasPrefix(strings.ToUpper(line), "EHLO") ||
				strings.HasPrefix(strings.ToUpper(line), "HELO") {
				_, _ = conn.Write([]byte("250 localhost\r\n"))
				continue
			}
			// Stall on MAIL FROM and everything after it.
		}
	}()
	return listener.Addr().String()
}

func TestHandleMessageStalledServer(t *testing.T) {
	shrinkSMTPTimeout(t)
	channel, err := InitChannel(&Config{
		SMTP: SMTP{Host: greetingThenStallServer(t)},
		From: "sender@example.com",
	})
	require.NoError(t, err)

	start := time.Now()
	err = channel.HandleMessage(&messages.Email{
		Recipients: []string{"recipient@example.com"},
		Subject:    "subject",
		Content:    "content",
	})
	require.Error(t, err)
	assert.Less(t, time.Since(start), 5*time.Second,
		"a server stalling mid-send must fail in bounded time")
}

// slowServer answers every SMTP command after a delay: responsive,
// but slow enough that the whole session takes far longer than one
// smtpTimeout. Per-phase deadlines must let it succeed; a single
// shared deadline for the send would cut it off mid-session.
func slowServer(t *testing.T, delay time.Duration) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		reply := func(s string) {
			time.Sleep(delay)
			_, _ = conn.Write([]byte(s))
		}
		reply("220 localhost ESMTP\r\n")
		reader := bufio.NewReader(conn)
		inData := false
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				return
			}
			if inData {
				if strings.TrimRight(line, "\r\n") == "." {
					inData = false
					reply("250 OK\r\n")
				}
				continue
			}
			switch cmd := strings.ToUpper(line); {
			case strings.HasPrefix(cmd, "EHLO"), strings.HasPrefix(cmd, "HELO"):
				reply("250 localhost\r\n")
			case strings.HasPrefix(cmd, "MAIL FROM"), strings.HasPrefix(cmd, "RCPT TO"):
				reply("250 OK\r\n")
			case strings.HasPrefix(cmd, "DATA"):
				inData = true
				reply("354 End data with <CR><LF>.<CR><LF>\r\n")
			case strings.HasPrefix(cmd, "QUIT"):
				reply("221 Bye\r\n")
				return
			default:
				reply("250 OK\r\n")
			}
		}
	}()
	return listener.Addr().String()
}

func TestHandleMessageSlowServer(t *testing.T) {
	// 60ms per response, 200ms per phase: greeting, EHLO, MAIL,
	// 2x RCPT, DATA, body acknowledgement and QUIT add up to well
	// over one budget, but no phase comes close to its own.
	shrinkSMTPTimeout(t)
	channel, err := InitChannel(&Config{
		SMTP: SMTP{Host: slowServer(t, 60*time.Millisecond)},
		From: "sender@example.com",
	})
	require.NoError(t, err)

	err = channel.HandleMessage(&messages.Email{
		Recipients: []string{"one@example.com", "two@example.com"},
		Subject:    "subject",
		Content:    "content",
	})
	require.NoError(t, err,
		"a slow but responsive server must not be cut off mid-send")
}
