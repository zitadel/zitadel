package login

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/zitadel/zitadel/internal/domain"
)

// Test_isChangePasswordStep guards that handleChangePassword only proceeds when the auth request
// has legitimately reached the change-password step, which nextSteps appends only after the first
// factor and any required MFA have succeeded. A request still waiting for the second factor must
// not let anyone who knows the current password change it.
func Test_isChangePasswordStep(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		authReq *domain.AuthRequest
		want    bool
	}{
		{
			name:    "nil auth request",
			authReq: nil,
			want:    false,
		},
		{
			name:    "no possible steps",
			authReq: &domain.AuthRequest{},
			want:    false,
		},
		{
			name: "loginname only - first factor (password) step",
			authReq: &domain.AuthRequest{
				PossibleSteps: []domain.NextStep{&domain.PasswordStep{}},
			},
			want: false,
		},
		{
			name: "password checked - MFA verification step",
			authReq: &domain.AuthRequest{
				PossibleSteps: []domain.NextStep{
					&domain.MFAVerificationStep{MFAProviders: []domain.MFAType{domain.MFATypeTOTP}},
				},
			},
			want: false,
		},
		{
			name: "password checked - MFA prompt step",
			authReq: &domain.AuthRequest{
				PossibleSteps: []domain.NextStep{&domain.MFAPromptStep{Required: true}},
			},
			want: false,
		},
		{
			name: "legitimate change-password step",
			authReq: &domain.AuthRequest{
				PossibleSteps: []domain.NextStep{&domain.ChangePasswordStep{}},
			},
			want: true,
		},
		{
			name: "legitimate change-password step for an expired password",
			authReq: &domain.AuthRequest{
				PossibleSteps: []domain.NextStep{&domain.ChangePasswordStep{Expired: true}, &domain.VerifyEMailStep{}},
			},
			want: true,
		},
		{
			name: "change-password step not first - only the current step counts",
			authReq: &domain.AuthRequest{
				PossibleSteps: []domain.NextStep{
					&domain.MFAVerificationStep{MFAProviders: []domain.MFAType{domain.MFATypeOTPSMS}},
					&domain.ChangePasswordStep{},
				},
			},
			want: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			assert.Equal(t, tc.want, isChangePasswordStep(tc.authReq))
		})
	}
}
