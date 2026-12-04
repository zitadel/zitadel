package eventstore

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/json"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/zitadel/oidc/v3/pkg/oidc"
	"github.com/zitadel/oidc/v3/pkg/op"
)

type staticKeySet struct {
	key *jose.JSONWebKey
}

func (s staticKeySet) VerifySignature(_ context.Context, jws *jose.JSONWebSignature) ([]byte, error) {
	return jws.Verify(s.key)
}

func Test_newJWTAccessTokenVerifier(t *testing.T) {
	const issuer = "https://issuer.example"
	tests := []struct {
		name  string
		alg   jose.SignatureAlgorithm
		curve elliptic.Curve
	}{
		{"ES256", jose.ES256, elliptic.P256()},
		{"ES384", jose.ES384, elliptic.P384()},
		{"ES512", jose.ES512, elliptic.P521()},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			private, err := ecdsa.GenerateKey(tt.curve, rand.Reader)
			require.NoError(t, err)
			signer, err := jose.NewSigner(
				jose.SigningKey{Algorithm: tt.alg, Key: jose.JSONWebKey{Key: private, KeyID: "key1"}},
				(&jose.SignerOptions{}).WithType("JWT"),
			)
			require.NoError(t, err)
			now := time.Now()
			payload, err := json.Marshal(&oidc.AccessTokenClaims{
				TokenClaims: oidc.TokenClaims{
					Issuer:     issuer,
					Subject:    "user1",
					Audience:   oidc.Audience{"client1"},
					Expiration: oidc.FromTime(now.Add(time.Hour)),
					IssuedAt:   oidc.FromTime(now),
					JWTID:      "token1",
				},
			})
			require.NoError(t, err)
			jws, err := signer.Sign(payload)
			require.NoError(t, err)
			token, err := jws.CompactSerialize()
			require.NoError(t, err)

			verifier := newJWTAccessTokenVerifier(issuer, staticKeySet{key: &jose.JSONWebKey{Key: &private.PublicKey, KeyID: "key1", Algorithm: string(tt.alg), Use: oidc.KeyUseSignature}})
			claims, err := op.VerifyAccessToken[*oidc.AccessTokenClaims](context.Background(), token, verifier)
			require.NoError(t, err)
			assert.Equal(t, "token1", claims.JWTID)
			assert.Equal(t, "user1", claims.Subject)
		})
	}
}
