//go:build !go1.27

package oidc

import "github.com/go-jose/go-jose/v4"

// mldsaWebKeyAlgs is empty: ML-DSA web keys need crypto/mldsa, which Go provides from 1.27.
var mldsaWebKeyAlgs []string

// mldsaClaimHash never applies: without crypto/mldsa no key signs with ML-DSA.
func mldsaClaimHash(string, jose.SignatureAlgorithm) (string, bool) {
	return "", false
}
