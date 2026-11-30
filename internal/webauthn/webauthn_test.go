package webauthn

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/types/known/structpb"

	http_util "github.com/zitadel/zitadel/internal/api/http"
	"github.com/zitadel/zitadel/internal/domain"
	es_models "github.com/zitadel/zitadel/internal/eventstore/v1/models"
	"github.com/zitadel/zitadel/internal/zerrors"
)

func TestConfig_serverFromContext(t *testing.T) {
	type args struct {
		ctx    context.Context
		id     string
		origin string
	}
	tests := []struct {
		name    string
		args    args
		want    *webauthn.WebAuthn
		wantErr error
	}{
		{
			name:    "webauthn error",
			args:    args{context.Background(), "", ""},
			wantErr: zerrors.ThrowInternal(nil, "WEBAU-UX9ta", "Errors.User.WebAuthN.ServerConfig"),
		},
		{
			name: "success from ctx",
			args: args{
				ctx:    http_util.WithDomainContext(context.Background(), &http_util.DomainCtx{InstanceHost: "example.com", Protocol: "https"}),
				id:     "",
				origin: "",
			},
			want: &webauthn.WebAuthn{
				Config: &webauthn.Config{
					RPDisplayName: "DisplayName",
					RPID:          "example.com",
					RPOrigins:     []string{"https://example.com"},
				},
			},
		},
		{
			name: "success from id",
			args: args{
				ctx:    http_util.WithDomainContext(context.Background(), &http_util.DomainCtx{InstanceHost: "example.com", Protocol: "https"}),
				id:     "external.com",
				origin: "https://external.com",
			},
			want: &webauthn.WebAuthn{
				Config: &webauthn.Config{
					RPDisplayName: "DisplayName",
					RPID:          "external.com",
					RPOrigins:     []string{"https://external.com"},
				},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := &Config{
				DisplayName:    "DisplayName",
				ExternalSecure: true,
			}
			got, err := w.serverFromContext(tt.args.ctx, tt.args.id, tt.args.origin)
			require.ErrorIs(t, err, tt.wantErr)
			if tt.want != nil {
				require.NotNil(t, got)
				assert.Equal(t, tt.want.Config.RPDisplayName, got.Config.RPDisplayName)
				assert.Equal(t, tt.want.Config.RPID, got.Config.RPID)
				assert.Equal(t, tt.want.Config.RPOrigins, got.Config.RPOrigins)
			}
		})
	}
}

func testWebAuthNTokens() []*domain.WebAuthNToken {
	return []*domain.WebAuthNToken{
		{
			// added through Console / Login V1 (no RP ID stored)
			KeyID:     []byte("legacy"),
			PublicKey: []byte("publicKey"),
			State:     domain.MFAStateReady,
		},
		{
			// added through the session API / Login V2 on the same domain
			KeyID:     []byte("same-domain"),
			PublicKey: []byte("publicKey"),
			State:     domain.MFAStateReady,
			RPID:      "login.example.com",
		},
		{
			// added on another domain
			KeyID:     []byte("other-domain"),
			PublicKey: []byte("publicKey"),
			State:     domain.MFAStateReady,
			RPID:      "other.com",
		},
	}
}

func testHuman() *domain.Human {
	return &domain.Human{
		ObjectRoot: es_models.ObjectRoot{AggregateID: "userID"},
		Username:   "username",
		Profile:    &domain.Profile{DisplayName: "Display Name"},
	}
}

func TestConfig_BeginLogin(t *testing.T) {
	tests := []struct {
		name      string
		domainCtx *http_util.DomainCtx
		rpID      string
		wantRPID  string
		wantIDs   [][]byte
	}{
		{
			name:      "rpID from context (Login V1), same instance domain",
			domainCtx: &http_util.DomainCtx{InstanceHost: "login.example.com", Protocol: "https"},
			rpID:      "",
			wantRPID:  "login.example.com",
			wantIDs:   [][]byte{[]byte("legacy"), []byte("same-domain")},
		},
		{
			name:      "rpID from context (Login V1), different instance domain",
			domainCtx: &http_util.DomainCtx{InstanceHost: "other.com", Protocol: "https"},
			rpID:      "",
			wantRPID:  "other.com",
			wantIDs:   [][]byte{[]byte("legacy"), []byte("other-domain")},
		},
		{
			name:      "rpID from context (Login V1), public host differs from instance host",
			domainCtx: &http_util.DomainCtx{InstanceHost: "instance.com", PublicHost: "login.example.com", Protocol: "https"},
			rpID:      "",
			wantRPID:  "login.example.com",
			wantIDs:   [][]byte{[]byte("legacy"), []byte("same-domain")},
		},
		{
			name:      "explicit rpID (session API)",
			domainCtx: &http_util.DomainCtx{InstanceHost: "instance.com", Protocol: "https"},
			rpID:      "login.example.com",
			wantRPID:  "login.example.com",
			wantIDs:   [][]byte{[]byte("same-domain")},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := &Config{DisplayName: "DisplayName", ExternalSecure: true}
			ctx := http_util.WithDomainContext(context.Background(), tt.domainCtx)
			got, err := w.BeginLogin(ctx, testHuman(), domain.UserVerificationRequirementPreferred, tt.rpID, testWebAuthNTokens()...)
			require.NoError(t, err)
			assert.Equal(t, tt.wantRPID, got.RPID)
			assert.Equal(t, tt.wantIDs, got.AllowedCredentialIDs)
		})
	}
}

func TestConfig_BeginRegistration(t *testing.T) {
	tests := []struct {
		name         string
		domainCtx    *http_util.DomainCtx
		rpID         string
		wantRPID     string
		wantExcluded []protocol.URLEncodedBase64
	}{
		{
			name:         "rpID from context (Login V1)",
			domainCtx:    &http_util.DomainCtx{InstanceHost: "login.example.com", Protocol: "https"},
			rpID:         "",
			wantRPID:     "login.example.com",
			wantExcluded: []protocol.URLEncodedBase64{[]byte("legacy"), []byte("same-domain")},
		},
		{
			name:         "explicit rpID (session API)",
			domainCtx:    &http_util.DomainCtx{InstanceHost: "instance.com", Protocol: "https"},
			rpID:         "login.example.com",
			wantRPID:     "login.example.com",
			wantExcluded: []protocol.URLEncodedBase64{[]byte("same-domain")},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := &Config{DisplayName: "DisplayName", ExternalSecure: true}
			ctx := http_util.WithDomainContext(context.Background(), tt.domainCtx)
			got, err := w.BeginRegistration(ctx, testHuman(), "accountName", domain.AuthenticatorAttachmentUnspecified, domain.UserVerificationRequirementPreferred, tt.rpID, testWebAuthNTokens()...)
			require.NoError(t, err)
			assert.Equal(t, tt.wantRPID, got.RPID)
			var creation protocol.CredentialCreation
			require.NoError(t, json.Unmarshal(got.CredentialCreationData, &creation))
			excluded := make([]protocol.URLEncodedBase64, len(creation.Response.CredentialExcludeList))
			for i, cred := range creation.Response.CredentialExcludeList {
				excluded[i] = cred.CredentialID
			}
			assert.Equal(t, tt.wantExcluded, excluded)
		})
	}
}

// TestConfig_FinishLogin_LoginV1 registers a credential through the session API (explicit RP ID)
// and authenticates with it through Login V1, which neither passes an RP ID on begin
// nor stores one on the reconstructed login challenge.
func TestConfig_FinishLogin_LoginV1(t *testing.T) {
	const rpID = "login.example.com"
	w := &Config{DisplayName: "DisplayName", ExternalSecure: true}
	ctx := http_util.WithDomainContext(context.Background(), &http_util.DomainCtx{InstanceHost: rpID, Protocol: "https"})
	client := NewClient("DisplayName", rpID, "https://"+rpID)
	user := testHuman()

	// registration through the session API
	registration, err := w.BeginRegistration(ctx, user, "accountName", domain.AuthenticatorAttachmentUnspecified, domain.UserVerificationRequirementDiscouraged, rpID)
	require.NoError(t, err)
	registration.AggregateID = user.AggregateID
	attestation, err := client.CreateAttestationResponseData(registration.CredentialCreationData)
	require.NoError(t, err)
	token, err := w.FinishRegistration(ctx, user, registration, "token", attestation)
	require.NoError(t, err)
	require.Equal(t, rpID, token.RPID)
	token.State = domain.MFAStateReady

	// login through Login V1
	login, err := w.BeginLogin(ctx, user, domain.UserVerificationRequirementDiscouraged, "", token)
	require.NoError(t, err)
	options := new(structpb.Struct)
	require.NoError(t, protojson.Unmarshal(login.CredentialAssertionData, options))
	assertion, err := client.CreateAssertionResponse(options, false)
	require.NoError(t, err)
	assertionData, err := protojson.Marshal(assertion)
	require.NoError(t, err)

	// Login V1 reconstructs the login challenge from the events, which do not contain the RP ID
	reconstructed := &domain.WebAuthNLogin{
		ObjectRoot:           es_models.ObjectRoot{AggregateID: user.AggregateID},
		Challenge:            login.Challenge,
		AllowedCredentialIDs: login.AllowedCredentialIDs,
		UserVerification:     login.UserVerification,
	}
	credential, err := w.FinishLogin(ctx, user, reconstructed, assertionData, token)
	require.NoError(t, err)
	assert.Equal(t, token.KeyID, credential.ID)
}
