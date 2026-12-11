//go:build go1.27

package crypto

import (
	"crypto/mldsa"
	"fmt"
)

// MLDSASupported reports whether this build can generate and use ML-DSA web keys.
func MLDSASupported() bool {
	return true
}

func generateMLDSAKey(set MLDSAParameterSet) (*mldsa.PrivateKey, error) {
	switch set {
	case MLDSAParameterSetMLDSA44:
		return mldsa.GenerateKey(mldsa.MLDSA44())
	case MLDSAParameterSetMLDSA65:
		return mldsa.GenerateKey(mldsa.MLDSA65())
	case MLDSAParameterSetMLDSA87:
		return mldsa.GenerateKey(mldsa.MLDSA87())
	case MLDSAParameterSetUnspecified:
		fallthrough
	default:
		return nil, fmt.Errorf("unknown ML-DSA parameter set %v", set)
	}
}
