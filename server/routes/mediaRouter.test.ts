import assert from 'node:assert/strict';
import test from 'node:test';
import {
  imageRouteIsViable,
  mapMediaFailure,
  videoRouteIsViable,
} from './mediaRouter.ts';

test('mapMediaFailure traduz timeout em erro acionável 504', () => {
  const failure = mapMediaFailure(new Error('Tempo limite de conexão/primeiro token excedido'), 'image');
  assert.equal(failure.status, 504);
  assert.equal(failure.code, 'provider_timeout');
  assert.match(failure.error, /demorou demais/i);
});

test('mapMediaFailure traduz HTTP 404 em modelo incompatível 422', () => {
  const failure = mapMediaFailure(
    new Error('NVIDIA (nvidia/nemotron-3.5-lightning-30b-a3b) falhou ao gerar imagem: HTTP 404'),
    'image'
  );
  assert.equal(failure.status, 422);
  assert.equal(failure.code, 'model_not_image_capable');
  assert.match(failure.error, /não gera imagens/i);
});

test('mapMediaFailure traduz ausência de chave em provedor não configurado', () => {
  const failure = mapMediaFailure(
    new Error('Nenhuma chave de API com suporte a imagem configurada. Configure GEMINI_API_KEY'),
    'image'
  );
  assert.equal(failure.status, 422);
  assert.equal(failure.code, 'image_provider_missing');
  assert.match(failure.error, /Configurações/i);
});

test('imageRouteIsViable rejeita modelo de texto e Gemini sem chave', () => {
  assert.equal(
    imageRouteIsViable({
      requestedModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      hasGeminiKey: false,
      externalCredentialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    }),
    false
  );

  assert.equal(
    imageRouteIsViable({
      requestedModel: 'gemini-3.1-flash-lite-image',
      hasGeminiKey: false,
      externalCredentialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    }),
    false
  );

  assert.equal(
    imageRouteIsViable({
      requestedModel: 'gemini-3.1-flash-lite-image',
      hasGeminiKey: true,
      externalCredentialModel: null,
    }),
    true
  );
});

test('imageRouteIsViable aceita credencial de imagem e rejeita credencial de texto', () => {
  assert.equal(
    imageRouteIsViable({
      requestedModel: '',
      hasGeminiKey: false,
      externalCredentialModel: 'dall-e-3',
    }),
    true
  );

  assert.equal(
    imageRouteIsViable({
      requestedModel: '',
      hasGeminiKey: false,
      externalCredentialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    }),
    false
  );
});

test('videoRouteIsViable rejeita modelo de texto e aceita Gemini Omni com chave', () => {
  assert.equal(
    videoRouteIsViable({
      requestedModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      hasGeminiKey: false,
      externalCredentialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    }),
    false
  );

  assert.equal(
    videoRouteIsViable({
      requestedModel: 'gemini-omni-1.2-flash',
      hasGeminiKey: true,
      externalCredentialModel: null,
    }),
    true
  );

  assert.equal(
    videoRouteIsViable({
      requestedModel: 'gemini-omni-1.2-flash',
      hasGeminiKey: false,
      externalCredentialModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    }),
    false
  );
});
