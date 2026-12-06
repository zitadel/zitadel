//go:build go1.27

package oidc

import (
	"context"
	"crypto/mldsa"
	"crypto/sha3"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	oidc_crypto "github.com/zitadel/oidc/v3/pkg/crypto"
	"github.com/zitadel/oidc/v3/pkg/oidc"
	"github.com/zitadel/oidc/v3/pkg/op"
)

// TestMLDSAWebKey_IDToken signs an ID token the way createIDToken does with an
// ML-DSA-65 web key, publishes the public key in a key set, and verifies the
// token against it.
func TestMLDSAWebKey_IDToken(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	const (
		issuer      = "https://issuer.example.com"
		keyID       = "mldsa-key"
		accessToken = "access-token-value"
	)
	assert.Contains(t, supportedSigningAlgs(), string(jose.MLDSA65), "discovery must advertise ML-DSA-65")

	private, err := mldsa.GenerateKey(mldsa.MLDSA65())
	require.NoError(t, err)
	privateJWK := &jose.JSONWebKey{Key: private, KeyID: keyID, Algorithm: string(jose.MLDSA65), Use: "sig"}

	// Publish and re-read the key set, as a relying party would.
	published, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{privateJWK.Public()}})
	require.NoError(t, err)
	assert.Contains(t, string(published), `"kty":"AKP"`)
	var keySet jose.JSONWebKeySet
	require.NoError(t, json.Unmarshal(published, &keySet))
	require.Len(t, keySet.Keys, 1)
	cache := newPublicKeyCache(ctx, time.Hour, func(_ context.Context, id string) (*jose.JSONWebKey, *time.Time, error) {
		require.Equal(t, keyID, id)
		return &keySet.Keys[0], nil, nil
	})

	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.MLDSA65, Key: privateJWK}, (&jose.SignerOptions{}).WithType("JWT"))
	require.NoError(t, err)
	claims := oidc.NewIDTokenClaims(issuer, "user1", []string{"client1"}, time.Now().Add(time.Hour), time.Now(), "nonce", "", nil, "client1", 0)
	claims.AccessTokenHash, err = claimHash(accessToken, jose.MLDSA65)
	require.NoError(t, err)
	idToken, err := oidc_crypto.Sign(claims, signer)
	require.NoError(t, err)

	// at_hash for ML-DSA is the left half of a 64 byte SHAKE256 output
	// (OpenID Connect Token Hash Algorithms 1.0, Table 1).
	sum := sha3.SumSHAKE256([]byte(accessToken), 64)
	assert.Equal(t, base64.RawURLEncoding.EncodeToString(sum[:32]), claims.AccessTokenHash)

	verifier := op.NewIDTokenHintVerifier(issuer, newOidcKeySet(cache), op.WithSupportedIDTokenHintSigningAlgorithms(supportedSigningAlgs()...))
	got, err := op.VerifyIDTokenHint[*oidc.IDTokenClaims](ctx, idToken, verifier)
	require.NoError(t, err)
	assert.Equal(t, "user1", got.Subject)
	assert.Equal(t, jose.MLDSA65, got.SignatureAlg)
	assert.Equal(t, claims.AccessTokenHash, got.AccessTokenHash)
	other, err := claimHash("another-access-token", got.SignatureAlg)
	require.NoError(t, err)
	assert.NotEqual(t, got.AccessTokenHash, other)

	// A token whose claims were changed after signing is refused.
	parts := strings.Split(idToken, ".")
	forged := *claims
	forged.Subject = "user2"
	payload, err := json.Marshal(&forged)
	require.NoError(t, err)
	_, err = op.VerifyIDTokenHint[*oidc.IDTokenClaims](ctx, parts[0]+"."+base64.RawURLEncoding.EncodeToString(payload)+"."+parts[2], verifier)
	require.Error(t, err)
}
