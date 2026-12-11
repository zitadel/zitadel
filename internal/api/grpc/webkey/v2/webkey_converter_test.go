package webkey

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/zitadel/zitadel/internal/crypto"
	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/query"
	"github.com/zitadel/zitadel/pkg/grpc/webkey/v2"
)

func Test_createWebKeyRequestToConfig(t *testing.T) {
	type args struct {
		req *webkey.CreateWebKeyRequest
	}
	tests := []struct {
		name string
		args args
		want crypto.WebKeyConfig
	}{
		{
			name: "RSA",
			args: args{&webkey.CreateWebKeyRequest{
				Key: &webkey.CreateWebKeyRequest_Rsa{
					Rsa: &webkey.RSA{
						Bits:   webkey.RSABits_RSA_BITS_3072,
						Hasher: webkey.RSAHasher_RSA_HASHER_SHA384,
					},
				},
			}},
			want: &crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits3072,
				Hasher: crypto.RSAHasherSHA384,
			},
		},
		{
			name: "ECDSA",
			args: args{&webkey.CreateWebKeyRequest{
				Key: &webkey.CreateWebKeyRequest_Ecdsa{
					Ecdsa: &webkey.ECDSA{
						Curve: webkey.ECDSACurve_ECDSA_CURVE_P384,
					},
				},
			}},
			want: &crypto.WebKeyECDSAConfig{
				Curve: crypto.EllipticCurveP384,
			},
		},
		{
			name: "ED25519",
			args: args{&webkey.CreateWebKeyRequest{
				Key: &webkey.CreateWebKeyRequest_Ed25519{
					Ed25519: &webkey.ED25519{},
				},
			}},
			want: &crypto.WebKeyED25519Config{},
		},
		{
			name: "ML-DSA",
			args: args{&webkey.CreateWebKeyRequest{
				Key: &webkey.CreateWebKeyRequest_Mldsa{
					Mldsa: &webkey.MLDSA{
						ParameterSet: webkey.MLDSAParameterSet_MLDSA_PARAMETER_SET_87,
					},
				},
			}},
			want: &crypto.WebKeyMLDSAConfig{
				ParameterSet: crypto.MLDSAParameterSetMLDSA87,
			},
		},
		{
			name: "default",
			args: args{&webkey.CreateWebKeyRequest{}},
			want: &crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits2048,
				Hasher: crypto.RSAHasherSHA256,
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := createWebKeyRequestToConfig(tt.args.req)
			assert.Equal(t, tt.want, got)
		})
	}
}

func Test_webKeyRSAConfigToCrypto(t *testing.T) {
	type args struct {
		config *webkey.RSA
	}
	tests := []struct {
		name string
		args args
		want *crypto.WebKeyRSAConfig
	}{
		{
			name: "unspecified",
			args: args{&webkey.RSA{
				Bits:   webkey.RSABits_RSA_BITS_UNSPECIFIED,
				Hasher: webkey.RSAHasher_RSA_HASHER_UNSPECIFIED,
			}},
			want: &crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits2048,
				Hasher: crypto.RSAHasherSHA256,
			},
		},
		{
			name: "2048, RSA256",
			args: args{&webkey.RSA{
				Bits:   webkey.RSABits_RSA_BITS_2048,
				Hasher: webkey.RSAHasher_RSA_HASHER_SHA256,
			}},
			want: &crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits2048,
				Hasher: crypto.RSAHasherSHA256,
			},
		},
		{
			name: "3072, RSA384",
			args: args{&webkey.RSA{
				Bits:   webkey.RSABits_RSA_BITS_3072,
				Hasher: webkey.RSAHasher_RSA_HASHER_SHA384,
			}},
			want: &crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits3072,
				Hasher: crypto.RSAHasherSHA384,
			},
		},
		{
			name: "4096, RSA512",
			args: args{&webkey.RSA{
				Bits:   webkey.RSABits_RSA_BITS_4096,
				Hasher: webkey.RSAHasher_RSA_HASHER_SHA512,
			}},
			want: &crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits4096,
				Hasher: crypto.RSAHasherSHA512,
			},
		},
		{
			name: "invalid",
			args: args{&webkey.RSA{
				Bits:   99,
				Hasher: 99,
			}},
			want: &crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits2048,
				Hasher: crypto.RSAHasherSHA256,
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := rsaToCrypto(tt.args.config)
			assert.Equal(t, tt.want, got)
		})
	}
}

func Test_webKeyECDSAConfigToCrypto(t *testing.T) {
	type args struct {
		config *webkey.ECDSA
	}
	tests := []struct {
		name string
		args args
		want *crypto.WebKeyECDSAConfig
	}{
		{
			name: "unspecified",
			args: args{&webkey.ECDSA{
				Curve: webkey.ECDSACurve_ECDSA_CURVE_UNSPECIFIED,
			}},
			want: &crypto.WebKeyECDSAConfig{
				Curve: crypto.EllipticCurveP256,
			},
		},
		{
			name: "P256",
			args: args{&webkey.ECDSA{
				Curve: webkey.ECDSACurve_ECDSA_CURVE_P256,
			}},
			want: &crypto.WebKeyECDSAConfig{
				Curve: crypto.EllipticCurveP256,
			},
		},
		{
			name: "P384",
			args: args{&webkey.ECDSA{
				Curve: webkey.ECDSACurve_ECDSA_CURVE_P384,
			}},
			want: &crypto.WebKeyECDSAConfig{
				Curve: crypto.EllipticCurveP384,
			},
		},
		{
			name: "P512",
			args: args{&webkey.ECDSA{
				Curve: webkey.ECDSACurve_ECDSA_CURVE_P512,
			}},
			want: &crypto.WebKeyECDSAConfig{
				Curve: crypto.EllipticCurveP512,
			},
		},
		{
			name: "invalid",
			args: args{&webkey.ECDSA{
				Curve: 99,
			}},
			want: &crypto.WebKeyECDSAConfig{
				Curve: crypto.EllipticCurveP256,
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := ecdsaToCrypto(tt.args.config)
			assert.Equal(t, tt.want, got)
		})
	}
}

func Test_webKeyDetailsListToPb(t *testing.T) {
	list := []query.WebKeyDetails{
		{
			KeyID:        "key1",
			CreationDate: time.Unix(123, 456),
			ChangeDate:   time.Unix(789, 0),
			Sequence:     123,
			State:        domain.WebKeyStateActive,
			Config: &crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits3072,
				Hasher: crypto.RSAHasherSHA384,
			},
		},
		{
			KeyID:        "key2",
			CreationDate: time.Unix(123, 456),
			ChangeDate:   time.Unix(789, 0),
			Sequence:     123,
			State:        domain.WebKeyStateActive,
			Config:       &crypto.WebKeyED25519Config{},
		},
	}
	want := []*webkey.WebKey{
		{
			Id:           "key1",
			CreationDate: &timestamppb.Timestamp{Seconds: 123, Nanos: 456},
			ChangeDate:   &timestamppb.Timestamp{Seconds: 789, Nanos: 0},
			State:        webkey.State_STATE_ACTIVE,
			Key: &webkey.WebKey_Rsa{
				Rsa: &webkey.RSA{
					Bits:   webkey.RSABits_RSA_BITS_3072,
					Hasher: webkey.RSAHasher_RSA_HASHER_SHA384,
				},
			},
		},
		{
			Id:           "key2",
			CreationDate: &timestamppb.Timestamp{Seconds: 123, Nanos: 456},
			ChangeDate:   &timestamppb.Timestamp{Seconds: 789, Nanos: 0},
			State:        webkey.State_STATE_ACTIVE,
			Key: &webkey.WebKey_Ed25519{
				Ed25519: &webkey.ED25519{},
			},
		},
	}
	got := webKeyDetailsListToPb(list)
	assert.Equal(t, want, got)
}

func Test_webKeyDetailsToPb(t *testing.T) {
	type args struct {
		details *query.WebKeyDetails
	}
	tests := []struct {
		name string
		args args
		want *webkey.WebKey
	}{
		{
			name: "RSA",
			args: args{&query.WebKeyDetails{
				KeyID:        "keyID",
				CreationDate: time.Unix(123, 456),
				ChangeDate:   time.Unix(789, 0),
				Sequence:     123,
				State:        domain.WebKeyStateActive,
				Config: &crypto.WebKeyRSAConfig{
					Bits:   crypto.RSABits3072,
					Hasher: crypto.RSAHasherSHA384,
				},
			}},
			want: &webkey.WebKey{
				Id:           "keyID",
				CreationDate: &timestamppb.Timestamp{Seconds: 123, Nanos: 456},
				ChangeDate:   &timestamppb.Timestamp{Seconds: 789, Nanos: 0},
				State:        webkey.State_STATE_ACTIVE,
				Key: &webkey.WebKey_Rsa{
					Rsa: &webkey.RSA{
						Bits:   webkey.RSABits_RSA_BITS_3072,
						Hasher: webkey.RSAHasher_RSA_HASHER_SHA384,
					},
				},
			},
		},
		{
			name: "ECDSA",
			args: args{&query.WebKeyDetails{
				KeyID:        "keyID",
				CreationDate: time.Unix(123, 456),
				ChangeDate:   time.Unix(789, 0),
				Sequence:     123,
				State:        domain.WebKeyStateActive,
				Config: &crypto.WebKeyECDSAConfig{
					Curve: crypto.EllipticCurveP384,
				},
			}},
			want: &webkey.WebKey{
				Id:           "keyID",
				CreationDate: &timestamppb.Timestamp{Seconds: 123, Nanos: 456},
				ChangeDate:   &timestamppb.Timestamp{Seconds: 789, Nanos: 0},
				State:        webkey.State_STATE_ACTIVE,
				Key: &webkey.WebKey_Ecdsa{
					Ecdsa: &webkey.ECDSA{
						Curve: webkey.ECDSACurve_ECDSA_CURVE_P384,
					},
				},
			},
		},
		{
			name: "ED25519",
			args: args{&query.WebKeyDetails{
				KeyID:        "keyID",
				CreationDate: time.Unix(123, 456),
				ChangeDate:   time.Unix(789, 0),
				Sequence:     123,
				State:        domain.WebKeyStateActive,
				Config:       &crypto.WebKeyED25519Config{},
			}},
			want: &webkey.WebKey{
				Id:           "keyID",
				CreationDate: &timestamppb.Timestamp{Seconds: 123, Nanos: 456},
				ChangeDate:   &timestamppb.Timestamp{Seconds: 789, Nanos: 0},
				State:        webkey.State_STATE_ACTIVE,
				Key: &webkey.WebKey_Ed25519{
					Ed25519: &webkey.ED25519{},
				},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := webKeyDetailsToPb(tt.args.details)
			assert.Equal(t, tt.want, got)
		})
	}
}

func Test_webKeyStateToPb(t *testing.T) {
	type args struct {
		state domain.WebKeyState
	}
	tests := []struct {
		name string
		args args
		want webkey.State
	}{
		{
			name: "unspecified",
			args: args{domain.WebKeyStateUnspecified},
			want: webkey.State_STATE_UNSPECIFIED,
		},
		{
			name: "initial",
			args: args{domain.WebKeyStateInitial},
			want: webkey.State_STATE_INITIAL,
		},
		{
			name: "active",
			args: args{domain.WebKeyStateActive},
			want: webkey.State_STATE_ACTIVE,
		},
		{
			name: "inactive",
			args: args{domain.WebKeyStateInactive},
			want: webkey.State_STATE_INACTIVE,
		},
		{
			name: "removed",
			args: args{domain.WebKeyStateRemoved},
			want: webkey.State_STATE_REMOVED,
		},
		{
			name: "invalid",
			args: args{99},
			want: webkey.State_STATE_UNSPECIFIED,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := webKeyStateToPb(tt.args.state)
			assert.Equal(t, tt.want, got)
		})
	}
}

func Test_webKeyRSAConfigToPb(t *testing.T) {
	type args struct {
		config *crypto.WebKeyRSAConfig
	}
	tests := []struct {
		name string
		args args
		want *webkey.RSA
	}{
		{
			name: "2048, RSA256",
			args: args{&crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits2048,
				Hasher: crypto.RSAHasherSHA256,
			}},
			want: &webkey.RSA{
				Bits:   webkey.RSABits_RSA_BITS_2048,
				Hasher: webkey.RSAHasher_RSA_HASHER_SHA256,
			},
		},
		{
			name: "3072, RSA384",
			args: args{&crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits3072,
				Hasher: crypto.RSAHasherSHA384,
			}},
			want: &webkey.RSA{
				Bits:   webkey.RSABits_RSA_BITS_3072,
				Hasher: webkey.RSAHasher_RSA_HASHER_SHA384,
			},
		},
		{
			name: "4096, RSA512",
			args: args{&crypto.WebKeyRSAConfig{
				Bits:   crypto.RSABits4096,
				Hasher: crypto.RSAHasherSHA512,
			}},
			want: &webkey.RSA{
				Bits:   webkey.RSABits_RSA_BITS_4096,
				Hasher: webkey.RSAHasher_RSA_HASHER_SHA512,
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := webKeyRSAConfigToPb(tt.args.config)
			assert.Equal(t, tt.want, got)
		})
	}
}

func Test_webKeyECDSAConfigToPb(t *testing.T) {
	type args struct {
		config *crypto.WebKeyECDSAConfig
	}
	tests := []struct {
		name string
		args args
		want *webkey.ECDSA
	}{
		{
			name: "P256",
			args: args{&crypto.WebKeyECDSAConfig{
				Curve: crypto.EllipticCurveP256,
			}},
			want: &webkey.ECDSA{
				Curve: webkey.ECDSACurve_ECDSA_CURVE_P256,
			},
		},
		{
			name: "P384",
			args: args{&crypto.WebKeyECDSAConfig{
				Curve: crypto.EllipticCurveP384,
			}},
			want: &webkey.ECDSA{
				Curve: webkey.ECDSACurve_ECDSA_CURVE_P384,
			},
		},
		{
			name: "P512",
			args: args{&crypto.WebKeyECDSAConfig{
				Curve: crypto.EllipticCurveP512,
			}},
			want: &webkey.ECDSA{
				Curve: webkey.ECDSACurve_ECDSA_CURVE_P512,
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := webKeyECDSAConfigToPb(tt.args.config)
			assert.Equal(t, tt.want, got)
		})
	}
}

func Test_mldsaToCrypto(t *testing.T) {
	tests := []struct {
		name string
		in   *webkey.MLDSA
		want crypto.MLDSAParameterSet
	}{
		{"nil", nil, crypto.MLDSAParameterSetMLDSA65},
		{"unspecified", &webkey.MLDSA{}, crypto.MLDSAParameterSetMLDSA65},
		{"44", &webkey.MLDSA{ParameterSet: webkey.MLDSAParameterSet_MLDSA_PARAMETER_SET_44}, crypto.MLDSAParameterSetMLDSA44},
		{"65", &webkey.MLDSA{ParameterSet: webkey.MLDSAParameterSet_MLDSA_PARAMETER_SET_65}, crypto.MLDSAParameterSetMLDSA65},
		{"87", &webkey.MLDSA{ParameterSet: webkey.MLDSAParameterSet_MLDSA_PARAMETER_SET_87}, crypto.MLDSAParameterSetMLDSA87},
		{"unknown", &webkey.MLDSA{ParameterSet: 99}, crypto.MLDSAParameterSetMLDSA65},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, &crypto.WebKeyMLDSAConfig{ParameterSet: tt.want}, mldsaToCrypto(tt.in))
		})
	}
}

func Test_webKeyMLDSAConfigToPb(t *testing.T) {
	tests := []struct {
		name string
		in   crypto.MLDSAParameterSet
		want webkey.MLDSAParameterSet
	}{
		{"unspecified", crypto.MLDSAParameterSetUnspecified, webkey.MLDSAParameterSet_MLDSA_PARAMETER_SET_UNSPECIFIED},
		{"44", crypto.MLDSAParameterSetMLDSA44, webkey.MLDSAParameterSet_MLDSA_PARAMETER_SET_44},
		{"65", crypto.MLDSAParameterSetMLDSA65, webkey.MLDSAParameterSet_MLDSA_PARAMETER_SET_65},
		{"87", crypto.MLDSAParameterSetMLDSA87, webkey.MLDSAParameterSet_MLDSA_PARAMETER_SET_87},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, &webkey.MLDSA{ParameterSet: tt.want}, webKeyMLDSAConfigToPb(&crypto.WebKeyMLDSAConfig{ParameterSet: tt.in}))
		})
	}
}

// An omitted ML-DSA parameter set passes validation and becomes the documented
// ML-DSA-65 default; a value outside the enum is still refused.
func Test_mldsaConfig_validationAndDefault(t *testing.T) {
	empty := &webkey.MLDSA{}
	assert.NoError(t, empty.Validate())
	assert.Equal(t, &crypto.WebKeyMLDSAConfig{ParameterSet: crypto.MLDSAParameterSetMLDSA65}, mldsaToCrypto(empty))

	assert.Error(t, (&webkey.MLDSA{ParameterSet: webkey.MLDSAParameterSet(99)}).Validate())
	assert.NoError(t, (&webkey.MLDSA{ParameterSet: webkey.MLDSAParameterSet_MLDSA_PARAMETER_SET_87}).Validate())
}
