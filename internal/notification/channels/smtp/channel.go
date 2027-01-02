package smtp

import (
	"crypto/tls"
	"errors"
	"net"
	"net/smtp"
	"time"

	"github.com/zitadel/logging"

	"github.com/zitadel/zitadel/internal/notification/channels"
	"github.com/zitadel/zitadel/internal/notification/messages"
	"github.com/zitadel/zitadel/internal/zerrors"
)

var _ channels.NotificationChannel = (*Email)(nil)

// smtpTimeout bounds every phase of an SMTP session: dial, TLS
// handshake, greeting, STARTTLS, authentication and sending. Each
// phase gets its own budget — the deadline is refreshed before
// authentication and before each send step (MAIL FROM, each RCPT TO,
// DATA, the body write and the final acknowledgement) — so a slow
// but responsive server with many recipients or a large body is not
// cut off mid-send, while no single phase can stall for longer than
// smtpTimeout. Without a deadline a server that accepts the
// connection but never answers blocks the send indefinitely, which
// in turn blocks the notification loops of every other instance
// sharing the process (#13352, #13313). It is a variable so tests
// can shrink it.
var smtpTimeout = 10 * time.Second

// refreshDeadline gives the next SMTP phase its own smtpTimeout
// budget. SetDeadline is a single point in time for reads and
// writes, not a per-operation timeout, so phases that share one
// deadline also share one budget.
func refreshDeadline(conn net.Conn) {
	if conn != nil {
		_ = conn.SetDeadline(time.Now().Add(smtpTimeout))
	}
}

type Email struct {
	smtpClient     *smtp.Client
	conn           net.Conn
	senderAddress  string
	senderName     string
	replyToAddress string
}

func InitChannel(cfg *Config) (*Email, error) {
	client, conn, err := cfg.SMTP.connectToSMTP(cfg.Tls)
	if err != nil {
		logging.New().WithError(err).Error("could not connect to smtp")
		return nil, err
	}
	logging.New().Debug("successfully initialized smtp email channel")
	return &Email{
		smtpClient:     client,
		conn:           conn,
		senderName:     cfg.FromName,
		senderAddress:  cfg.From,
		replyToAddress: cfg.ReplyToAddress,
	}, nil
}

func (email *Email) HandleMessage(message channels.Message) error {
	defer email.smtpClient.Close()
	emailMsg, ok := message.(*messages.Email)
	if !ok {
		return zerrors.ThrowInternal(nil, "EMAIL-s8JLs", "Errors.SMTP.NotEmailMessage")
	}

	if emailMsg.Content == "" || emailMsg.Subject == "" || len(emailMsg.Recipients) == 0 {
		return zerrors.ThrowInternal(nil, "EMAIL-zGemZ", "Errors.SMTP.RequiredAttributes")
	}
	emailMsg.SenderEmail = email.senderAddress
	emailMsg.SenderName = email.senderName
	emailMsg.ReplyToAddress = email.replyToAddress
	// To && From. Each step refreshes the deadline so it gets its
	// own budget instead of sharing one across the whole send.
	refreshDeadline(email.conn)
	if err := email.smtpClient.Mail(emailMsg.SenderEmail); err != nil {
		return zerrors.ThrowInternal(err, "EMAIL-s3is3", "Errors.SMTP.CouldNotSetSender")
	}
	for _, recp := range append(append(emailMsg.Recipients, emailMsg.CC...), emailMsg.BCC...) {
		refreshDeadline(email.conn)
		if err := email.smtpClient.Rcpt(recp); err != nil {
			return zerrors.ThrowInternal(err, "EMAIL-s4is4", "Errors.SMTP.CouldNotSetRecipient")
		}
	}

	// Data
	refreshDeadline(email.conn)
	w, err := email.smtpClient.Data()
	if err != nil {
		return err
	}

	content, err := emailMsg.GetContent()
	if err != nil {
		return err
	}

	refreshDeadline(email.conn)
	_, err = w.Write([]byte(content))
	if err != nil {
		return err
	}

	// Close waits for the server to acknowledge the message.
	refreshDeadline(email.conn)
	err = w.Close()
	if err != nil {
		return err
	}

	refreshDeadline(email.conn)
	return email.smtpClient.Quit()
}

func (smtpConfig SMTP) connectToSMTP(tlsRequired bool) (client *smtp.Client, conn net.Conn, err error) {
	host, _, err := net.SplitHostPort(smtpConfig.Host)
	if err != nil {
		return nil, nil, zerrors.ThrowInternal(err, "EMAIL-spR56", "Errors.SMTP.CouldNotSplit")
	}

	if !tlsRequired {
		client, conn, err = smtpConfig.getSMTPClient(host)
	} else {
		client, conn, err = smtpConfig.getSMTPClientWithTls(host)
	}
	if err != nil {
		return nil, nil, err
	}

	// Authentication gets its own budget, not whatever is left of
	// the greeting/STARTTLS deadline.
	refreshDeadline(conn)
	err = smtpConfig.smtpAuth(client, host)
	if err != nil {
		_ = conn.Close()
		return nil, nil, err
	}
	return client, conn, nil
}

func (smtpConfig SMTP) getSMTPClient(host string) (*smtp.Client, net.Conn, error) {
	dialer := &net.Dialer{Timeout: smtpTimeout}
	conn, err := dialer.Dial("tcp", smtpConfig.Host)
	if err != nil {
		return nil, nil, zerrors.ThrowInternal(err, "EMAIL-skwos", "Errors.SMTP.CouldNotDial")
	}
	// Bound the greeting read in NewClient (and, for STARTTLS, the
	// handshake that follows) as well as the dial itself.
	_ = conn.SetDeadline(time.Now().Add(smtpTimeout))
	client, err := smtp.NewClient(conn, host)
	if err != nil {
		_ = conn.Close()
		return nil, nil, zerrors.ThrowInternal(err, "EMAIL-skwos", "Errors.SMTP.CouldNotDial")
	}
	return client, conn, nil
}

func (smtpConfig SMTP) getSMTPClientWithTls(host string) (*smtp.Client, net.Conn, error) {
	// DialWithDialer applies the dialer timeout to the TCP dial and
	// the TLS handshake.
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: smtpTimeout}, "tcp", smtpConfig.Host, &tls.Config{})

	if errors.As(err, &tls.RecordHeaderError{}) {
		logging.OnError(err).Warn("could not connect using normal tls. trying starttls instead...")
		return smtpConfig.getSMTPClientWithStartTls(host)
	}

	if err != nil {
		return nil, nil, zerrors.ThrowInternal(err, "EMAIL-sl39s", "Errors.SMTP.CouldNotDialTLS")
	}

	_ = conn.SetDeadline(time.Now().Add(smtpTimeout))
	client, err := smtp.NewClient(conn, host)
	if err != nil {
		_ = conn.Close()
		return nil, nil, zerrors.ThrowInternal(err, "EMAIL-skwi4", "Errors.SMTP.CouldNotCreateClient")
	}
	return client, conn, err
}

func (smtpConfig SMTP) getSMTPClientWithStartTls(host string) (*smtp.Client, net.Conn, error) {
	client, conn, err := smtpConfig.getSMTPClient(host)
	if err != nil {
		return nil, nil, err
	}

	// StartTLS runs over conn, so the deadline set in getSMTPClient
	// bounds the handshake too.
	if err := client.StartTLS(&tls.Config{
		ServerName: host,
	}); err != nil {
		_ = conn.Close()
		return nil, nil, zerrors.ThrowInternal(err, "EMAIL-guvsQ", "Errors.SMTP.CouldNotStartTLS")
	}
	return client, conn, nil
}

func (smtpConfig SMTP) smtpAuth(client *smtp.Client, host string) error {
	if smtpConfig.XOAuth2Auth != nil {
		err := client.Auth(XOAuth2Auth(*smtpConfig.XOAuth2Auth, host))
		if err != nil {
			return zerrors.ThrowInternal(err, "EMAIL-av88SB", "Errors.SMTP.CouldNotXOAuth2")
		}
		return nil
	}

	if smtpConfig.PlainAuth != nil {
		err := client.Auth(PlainOrLoginAuth(*smtpConfig.PlainAuth, host))
		if err != nil {
			return zerrors.ThrowInternal(err, "EMAIL-s9kfs", "Errors.SMTP.CouldNotAuth")
		}
		return nil
	}

	return nil
}

func TestConfiguration(cfg *Config, testEmail string) error {
	client, conn, err := cfg.SMTP.connectToSMTP(cfg.Tls)
	if err != nil {
		return err
	}

	defer client.Close()

	message := &messages.Email{
		Recipients:  []string{testEmail},
		Subject:     "Test email",
		Content:     "This is a test email to check if your SMTP provider works fine",
		SenderEmail: cfg.From,
		SenderName:  cfg.FromName,
	}

	refreshDeadline(conn)
	if err := client.Mail(cfg.From); err != nil {
		return zerrors.ThrowInternal(err, "EMAIL-s5is5", "Errors.SMTP.CouldNotSetSender")
	}

	refreshDeadline(conn)
	if err := client.Rcpt(testEmail); err != nil {
		return zerrors.ThrowInternal(err, "EMAIL-s6is6", "Errors.SMTP.CouldNotSetRecipient")
	}

	// Open data connection
	refreshDeadline(conn)
	w, err := client.Data()
	if err != nil {
		return err
	}

	// Send content
	content, err := message.GetContent()
	if err != nil {
		return err
	}
	refreshDeadline(conn)
	_, err = w.Write([]byte(content))
	if err != nil {
		return err
	}

	// Close IO and quit smtp connection
	refreshDeadline(conn)
	err = w.Close()
	if err != nil {
		return err
	}

	refreshDeadline(conn)
	return client.Quit()
}
