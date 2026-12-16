//go:build !go1.27

package crypto

import "errors"

// MLDSASupported reports whether this build can generate and use ML-DSA web keys.
// crypto/mldsa is only available from Go 1.27.
func MLDSASupported() bool {
	return false
}

func generateMLDSAKey(MLDSAParameterSet) (any, error) {
	return nil, errors.New("ML-DSA web keys require ZITADEL to be built with Go 1.27 or later")
}
