package webkey

import (
	"encoding/json"
	"testing"

	"github.com/go-jose/go-jose/v4"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestAddedEvent_JSON(t *testing.T) {
	t.Run("supported public key", func(t *testing.T) {
		stored := `{"privateKey":null,"publicKey":{"use":"sig","kty":"OKP","kid":"key1","crv":"Ed25519","alg":"EdDSA","x":"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"},"config":{},"configType":"ED25519"}`
		var event AddedEvent
		require.NoError(t, json.Unmarshal([]byte(stored), &event))
		require.NotNil(t, event.PublicKey)
		assert.Equal(t, "key1", event.PublicKey.KeyID)
		assert.Nil(t, event.UnsupportedPublicKey)
		again, err := json.Marshal(&event)
		require.NoError(t, err)
		assert.JSONEq(t, stored, string(again))
	})
	t.Run("public key of an unsupported type is kept, not an error", func(t *testing.T) {
		// Stands in for an ML-DSA key read by a binary built without ML-DSA.
		publicKey := `{"kty":"XYZ","alg":"XYZ-1","kid":"key1","use":"sig","pub":"AAAA"}`
		require.Error(t, json.Unmarshal([]byte(publicKey), new(jose.JSONWebKey)))
		stored := `{"privateKey":null,"publicKey":` + publicKey + `,"config":{},"configType":"MLDSA"}`
		var event AddedEvent
		require.NoError(t, json.Unmarshal([]byte(stored), &event))
		assert.Nil(t, event.PublicKey)
		assert.JSONEq(t, publicKey, string(event.UnsupportedPublicKey))
		again, err := json.Marshal(&event)
		require.NoError(t, err)
		assert.JSONEq(t, stored, string(again), "the stored key is written back unchanged")
	})
	t.Run("no public key", func(t *testing.T) {
		var event AddedEvent
		require.NoError(t, json.Unmarshal([]byte(`{"publicKey":null,"configType":"ED25519"}`), &event))
		assert.Nil(t, event.PublicKey)
		assert.Nil(t, event.UnsupportedPublicKey)
	})
	t.Run("malformed event is an error", func(t *testing.T) {
		require.Error(t, json.Unmarshal([]byte(`{"publicKey":`), new(AddedEvent)))
	})
}
