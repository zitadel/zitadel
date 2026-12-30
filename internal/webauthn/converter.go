package webauthn

import (
	"context"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/zitadel/zitadel/internal/api/http"
	"github.com/zitadel/zitadel/internal/domain"
)

func WebAuthNsToCredentials(ctx context.Context, webAuthNs []*domain.WebAuthNToken, rpID string) []webauthn.Credential {
	// only add credentials that either match the rpID or
	// if they were added through Management Console / old login UI, there is no stored rpID set;
	// then we check if the requested rpID matches the instance domain
	return webAuthNsToCredentials(webAuthNs, func(webAuthN *domain.WebAuthNToken) bool {
		return webAuthN.RPID == rpID ||
			(webAuthN.RPID == "" && rpID == http.DomainContext(ctx).InstanceDomain())
	})
}

// webAuthNsToCredentialsForResolvedRPID is used when no RP ID was requested explicitly (Login V1 / Management Console),
// in which case the RP ID is resolved from the request's domain context.
// It returns all credentials added without a stored rpID (Login V1 / Management Console)
// and additionally the ones added through the session API / Login V2 for the resolved RP ID.
func webAuthNsToCredentialsForResolvedRPID(webAuthNs []*domain.WebAuthNToken, resolvedRPID string) []webauthn.Credential {
	return webAuthNsToCredentials(webAuthNs, func(webAuthN *domain.WebAuthNToken) bool {
		return webAuthN.RPID == "" || webAuthN.RPID == resolvedRPID
	})
}

func webAuthNsToCredentials(webAuthNs []*domain.WebAuthNToken, matchesRPID func(*domain.WebAuthNToken) bool) []webauthn.Credential {
	creds := make([]webauthn.Credential, 0)
	for _, webAuthN := range webAuthNs {
		// only add credentials that are ready and match the RP ID
		if webAuthN.State == domain.MFAStateReady && matchesRPID(webAuthN) {
			creds = append(creds, webauthn.Credential{
				ID:              webAuthN.KeyID,
				PublicKey:       webAuthN.PublicKey,
				AttestationType: webAuthN.AttestationType,
				Authenticator: webauthn.Authenticator{
					AAGUID:    webAuthN.AAGUID,
					SignCount: webAuthN.SignCount,
				},
			})
		}
	}
	return creds
}

func WebAuthNToSessionData(webAuthN *domain.WebAuthNToken) webauthn.SessionData {
	return webauthn.SessionData{
		Challenge:            webAuthN.Challenge,
		UserID:               []byte(webAuthN.AggregateID),
		AllowedCredentialIDs: webAuthN.AllowedCredentialIDs,
		UserVerification:     UserVerificationFromDomain(webAuthN.UserVerification),
	}
}

func WebAuthNLoginToSessionData(webAuthN *domain.WebAuthNLogin) webauthn.SessionData {
	return webauthn.SessionData{
		Challenge:            webAuthN.Challenge,
		UserID:               []byte(webAuthN.AggregateID),
		AllowedCredentialIDs: webAuthN.AllowedCredentialIDs,
		UserVerification:     UserVerificationFromDomain(webAuthN.UserVerification),
	}
}

func UserVerificationToDomain(verification protocol.UserVerificationRequirement) domain.UserVerificationRequirement {
	switch verification {
	case protocol.VerificationRequired:
		return domain.UserVerificationRequirementRequired
	case protocol.VerificationPreferred:
		return domain.UserVerificationRequirementPreferred
	case protocol.VerificationDiscouraged:
		return domain.UserVerificationRequirementDiscouraged
	default:
		return domain.UserVerificationRequirementUnspecified
	}
}

func UserVerificationFromDomain(verification domain.UserVerificationRequirement) protocol.UserVerificationRequirement {
	switch verification {
	case domain.UserVerificationRequirementRequired:
		return protocol.VerificationRequired
	case domain.UserVerificationRequirementPreferred:
		return protocol.VerificationPreferred
	case domain.UserVerificationRequirementDiscouraged:
		return protocol.VerificationDiscouraged
	default:
		return protocol.VerificationDiscouraged
	}
}

func AuthenticatorAttachmentFromDomain(authType domain.AuthenticatorAttachment) protocol.AuthenticatorAttachment {
	switch authType {
	case domain.AuthenticatorAttachmentPlattform:
		return protocol.Platform
	case domain.AuthenticatorAttachmentCrossPlattform:
		return protocol.CrossPlatform
	default:
		return ""
	}
}
