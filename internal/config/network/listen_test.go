package network

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestListenAddress(t *testing.T) {
	tests := []struct {
		name string
		host string
		want string
	}{
		{name: "all interfaces", host: "", want: ":8080"},
		{name: "ipv4 unspecified", host: "0.0.0.0", want: "0.0.0.0:8080"},
		{name: "ipv4 loopback", host: "127.0.0.1", want: "127.0.0.1:8080"},
		{name: "ipv6 loopback", host: "::1", want: "[::1]:8080"},
		{name: "hostname", host: "localhost", want: "localhost:8080"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, ListenAddress(tt.host, 8080))
		})
	}
}

func TestLocalAddress(t *testing.T) {
	tests := []struct {
		name string
		host string
		want string
	}{
		{name: "all interfaces", host: "", want: "localhost:8080"},
		{name: "ipv4 unspecified", host: "0.0.0.0", want: "localhost:8080"},
		{name: "ipv6 unspecified", host: "::", want: "localhost:8080"},
		{name: "ipv4 loopback", host: "127.0.0.1", want: "127.0.0.1:8080"},
		{name: "ipv6 loopback", host: "::1", want: "[::1]:8080"},
		{name: "private ipv4", host: "10.0.0.5", want: "10.0.0.5:8080"},
		{name: "hostname", host: "zitadel.internal", want: "zitadel.internal:8080"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, LocalAddress(tt.host, 8080))
		})
	}
}
