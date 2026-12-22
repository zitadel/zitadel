package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
)

// hostedLoginTranslationEtagBytes keeps the hex encoded etag at the 32 characters
// that the settings API documents.
const hostedLoginTranslationEtagBytes = 16

// HostedLoginTranslationEtag identifies the content of a hosted login translation.
// It is a truncated SHA-256 hash, because MD5 is not allowed in FIPS 140-3 mode.
func HostedLoginTranslationEtag(translation map[string]any) string {
	hash := sha256.Sum256(fmt.Append(nil, translation))
	return hex.EncodeToString(hash[:hostedLoginTranslationEtagBytes])
}
