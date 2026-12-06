package command

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/crypto"
)

func Test_instanceWebKeyConfig_mldsa(t *testing.T) {
	setup := func(parameterSet crypto.MLDSAParameterSet) *InstanceSetup {
		s := new(InstanceSetup)
		s.WebKeys.Type = crypto.WebKeyConfigTypeMLDSA
		s.WebKeys.Config.MLDSAParameterSet = parameterSet
		return s
	}
	// Selecting ML-DSA without a parameter set, as environment-only configuration can, gives ML-DSA-65.
	conf, err := instanceWebKeyConfig(setup(crypto.MLDSAParameterSetUnspecified))
	require.NoError(t, err)
	assert.Equal(t, &crypto.WebKeyMLDSAConfig{ParameterSet: crypto.MLDSAParameterSetMLDSA65}, conf)

	conf, err = instanceWebKeyConfig(setup(crypto.MLDSAParameterSetMLDSA87))
	require.NoError(t, err)
	assert.Equal(t, &crypto.WebKeyMLDSAConfig{ParameterSet: crypto.MLDSAParameterSetMLDSA87}, conf)

	conf, err = instanceWebKeyConfig(new(InstanceSetup))
	require.NoError(t, err)
	assert.Nil(t, conf, "web keys disabled")
}
