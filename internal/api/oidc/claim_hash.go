package oidc

import (
	"github.com/go-jose/go-jose/v4"
	"github.com/zitadel/oidc/v3/pkg/oidc"
)

// claimHash is oidc.ClaimHash, extended with the ML-DSA algorithms of web keys.
func claimHash(token string, alg jose.SignatureAlgorithm) (string, error) {
	if hash, ok := mldsaClaimHash(token, alg); ok {
		return hash, nil
	}
	return oidc.ClaimHash(token, alg)
}
