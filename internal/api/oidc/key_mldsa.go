//go:build go1.27

package oidc

import (
	"crypto/sha3"
	"encoding/base64"

	"github.com/go-jose/go-jose/v4"
)

// mldsaWebKeyAlgs are the ML-DSA (FIPS 204, RFC 9964) algorithms of web keys.
// They need crypto/mldsa, which Go provides from 1.27.
var mldsaWebKeyAlgs = []string{
	string(jose.MLDSA44),
	string(jose.MLDSA65),
	string(jose.MLDSA87),
}

// mldsaClaimHash is the at_hash or c_hash of token for an ML-DSA algorithm:
// the left half of a 64 byte SHAKE256 output (OpenID Connect Token Hash
// Algorithms 1.0). ok is false for any other algorithm.
func mldsaClaimHash(token string, alg jose.SignatureAlgorithm) (hash string, ok bool) {
	switch alg {
	case jose.MLDSA44, jose.MLDSA65, jose.MLDSA87:
		sum := sha3.SumSHAKE256([]byte(token), 64)
		return base64.RawURLEncoding.EncodeToString(sum[:32]), true
	default:
		return "", false
	}
}
