package network

import "strings"

// MLKEMKeyExchangeDisabled reports whether godebug (the value of the GODEBUG environment
// variable) turns off the hybrid ML-KEM key exchanges in TLS.
//
// Since Go 1.24 the default TLS key exchange preferences start with X25519MLKEM768, and
// since Go 1.26 also include SecP256r1MLKEM768 and SecP384r1MLKEM1024. ZITADEL does not set
// tls.Config.CurvePreferences, so it uses these defaults for the TLS connections it serves
// (TLS mode enabled) and the ones it opens. tlsmlkem=0 removes all three; tlssecpmlkem=0
// removes only the two added in Go 1.26 and keeps X25519MLKEM768, so it is not reported.
//
// It parses the value as the Go runtime does: settings are separated by commas without
// trimming spaces, and a later occurrence of the setting overrides an earlier one.
func MLKEMKeyExchangeDisabled(godebug string) bool {
	disabled := false
	for _, setting := range strings.Split(godebug, ",") {
		if key, value, ok := strings.Cut(setting, "="); ok && key == "tlsmlkem" {
			disabled = value == "0"
		}
	}
	return disabled
}
