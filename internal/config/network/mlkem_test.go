package network

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestMLKEMKeyExchangeDisabled(t *testing.T) {
	tests := []struct {
		name    string
		godebug string
		want    bool
	}{
		{name: "unset", godebug: "", want: false},
		{name: "other settings", godebug: "http2client=0,tlsrsakex=1", want: false},
		{name: "explicitly on", godebug: "tlsmlkem=1", want: false},
		{name: "off", godebug: "tlsmlkem=0", want: true},
		{name: "off among others", godebug: "x509sha1=1,tlsmlkem=0,http2client=0", want: true},
		{name: "only the go 1.26 hybrids off", godebug: "tlssecpmlkem=0", want: false},
		{name: "later setting wins", godebug: "tlsmlkem=0,tlsmlkem=1", want: false},
		{name: "later setting wins off", godebug: "tlsmlkem=1,tlsmlkem=0", want: true},
		{name: "spaces are not trimmed, as in the Go runtime", godebug: " tlsmlkem=0", want: false},
		{name: "other setting with the same prefix", godebug: "tlsmlkemx=0", want: false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, MLKEMKeyExchangeDisabled(tt.godebug))
		})
	}
}
