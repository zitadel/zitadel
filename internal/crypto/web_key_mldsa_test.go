//go:build go1.27

package crypto

import (
	"crypto/mldsa"
	"encoding/json"
	"testing"

	"github.com/go-jose/go-jose/v4"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/zerrors"
)

func TestWebKeyMLDSAConfig_Alg(t *testing.T) {
	tests := []struct {
		name         string
		parameterSet MLDSAParameterSet
		want         jose.SignatureAlgorithm
	}{
		{"unspecified", MLDSAParameterSetUnspecified, ""},
		{"ML-DSA-44", MLDSAParameterSetMLDSA44, jose.MLDSA44},
		{"ML-DSA-65", MLDSAParameterSetMLDSA65, jose.MLDSA65},
		{"ML-DSA-87", MLDSAParameterSetMLDSA87, jose.MLDSA87},
		{"unknown", 99, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, WebKeyMLDSAConfig{ParameterSet: tt.parameterSet}.Alg())
		})
	}
}

func TestWebKeyMLDSAConfig_IsValid(t *testing.T) {
	tests := []struct {
		name         string
		parameterSet MLDSAParameterSet
		wantErr      error
	}{
		{"unspecified", MLDSAParameterSetUnspecified, zerrors.ThrowInvalidArgument(nil, "CRYPTO-Mahd5", "Errors.WebKey.Config")},
		{"unknown", 99, zerrors.ThrowInvalidArgument(nil, "CRYPTO-Mahd5", "Errors.WebKey.Config")},
		{"ML-DSA-65", MLDSAParameterSetMLDSA65, nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := WebKeyMLDSAConfig{ParameterSet: tt.parameterSet}.IsValid()
			require.ErrorIs(t, err, tt.wantErr)
		})
	}
}

func Test_generateWebKey_MLDSA(t *testing.T) {
	tests := []struct {
		parameterSet MLDSAParameterSet
		alg          string
		params       mldsa.Parameters
	}{
		{MLDSAParameterSetMLDSA44, "ML-DSA-44", mldsa.MLDSA44()},
		{MLDSAParameterSetMLDSA65, "ML-DSA-65", mldsa.MLDSA65()},
		{MLDSAParameterSetMLDSA87, "ML-DSA-87", mldsa.MLDSA87()},
	}
	for _, tt := range tests {
		t.Run(tt.alg, func(t *testing.T) {
			private, public, err := generateWebKey("keyID", &WebKeyMLDSAConfig{ParameterSet: tt.parameterSet})
			require.NoError(t, err)
			assertJSONWebKey("keyID", tt.alg, "sig", false)(t, private)
			assertJSONWebKey("keyID", tt.alg, "sig", true)(t, public)

			// The private key is stored encrypted as JSON and must survive the round trip.
			data, err := json.Marshal(private)
			require.NoError(t, err)
			var gotPrivate jose.JSONWebKey
			require.NoError(t, json.Unmarshal(data, &gotPrivate))
			key, ok := gotPrivate.Key.(*mldsa.PrivateKey)
			require.True(t, ok, "private key type %T", gotPrivate.Key)
			assert.Equal(t, tt.params, key.PublicKey().Parameters())
			assert.True(t, key.Equal(private.Key))

			// The public key is published in the key set as an AKP key (RFC 9964).
			data, err = json.Marshal(public)
			require.NoError(t, err)
			var raw map[string]any
			require.NoError(t, json.Unmarshal(data, &raw))
			assert.Equal(t, "AKP", raw["kty"])
			assert.Equal(t, tt.alg, raw["alg"])
			assert.NotContains(t, raw, "priv")
		})
	}
}
