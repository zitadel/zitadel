package sign

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"testing"

	"github.com/go-jose/go-jose/v4"
	"github.com/stretchr/testify/require"
)

func TestResourceSigners(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	calls := 0
	access, id := ResourceSigners(func(context.Context) (*jose.JSONWebKey, error) {
		calls++
		return &jose.JSONWebKey{Key: key, Algorithm: string(jose.ES256), KeyID: "active"}, nil
	})
	for _, tc := range []struct {
		get SignerFunc
		typ string
	}{{access, "at+jwt"}, {id, "JWT"}} {
		signer, alg, err := tc.get(t.Context())
		require.NoError(t, err)
		require.Equal(t, jose.ES256, alg)
		signed, err := signer.Sign([]byte("{}"))
		require.NoError(t, err)
		compact, err := signed.CompactSerialize()
		require.NoError(t, err)
		parsed, err := jose.ParseSigned(compact, []jose.SignatureAlgorithm{jose.ES256})
		require.NoError(t, err)
		_, err = parsed.Verify(&key.PublicKey)
		require.NoError(t, err)
		require.Equal(t, "active", parsed.Signatures[0].Protected.KeyID)
		require.Equal(t, tc.typ, parsed.Signatures[0].Protected.ExtraHeaders[jose.HeaderType])
	}
	require.Equal(t, 1, calls)
}
