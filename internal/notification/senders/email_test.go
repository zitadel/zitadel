package senders

import (
	"context"
	"errors"
	"net"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/notification/channels/email"
	"github.com/zitadel/zitadel/internal/notification/channels/fs"
	"github.com/zitadel/zitadel/internal/notification/channels/log"
	"github.com/zitadel/zitadel/internal/notification/channels/smtp"
)

func TestEmailChannels_SMTPUnavailable(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	addr := l.Addr().String()
	require.NoError(t, l.Close())

	chain, err := EmailChannels(
		context.Background(),
		&email.Config{SMTPConfig: &smtp.Config{SMTP: smtp.SMTP{Host: addr}, From: "noreply@accounts.example.com"}},
		func(context.Context) (*fs.Config, error) { return nil, errors.New("not configured") },
		func(context.Context) (*log.Config, error) { return &log.Config{}, nil },
		"", "",
	)
	assert.Error(t, err)
	assert.Nil(t, chain)
}
