//go:build !go1.27

package crypto

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/zerrors"
)

func TestWebKeyMLDSAConfig_IsValid_unsupported(t *testing.T) {
	require.False(t, MLDSASupported())
	err := WebKeyMLDSAConfig{ParameterSet: MLDSAParameterSetMLDSA65}.IsValid()
	require.ErrorIs(t, err, zerrors.ThrowInvalidArgument(nil, "CRYPTO-oob2E", "Errors.WebKey.Config"))

	_, _, err = generateWebKey("keyID", &WebKeyMLDSAConfig{ParameterSet: MLDSAParameterSetMLDSA65})
	require.ErrorIs(t, err, zerrors.ThrowInvalidArgument(nil, "CRYPTO-oob2E", "Errors.WebKey.Config"))
}
