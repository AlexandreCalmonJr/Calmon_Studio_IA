import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isGeminiImageModelName,
  isDeprecatedModelName,
  resolveModelCapabilities,
  supportsCapability,
} from './modelCapabilities.ts';

test('resolveModelCapabilities classifica modelos de texto comuns como texto', () => {
  assert.deepEqual(resolveModelCapabilities('nvidia/nemotron-3.5-lightning-30b-a3b'), ['text']);
  assert.deepEqual(resolveModelCapabilities('gpt-4o-mini'), ['text']);
  assert.deepEqual(resolveModelCapabilities('minimaxai/minimax-m3.1-flash'), ['text']);
  assert.deepEqual(resolveModelCapabilities(''), ['text']);
});

test('resolveModelCapabilities reconhece modelos de imagem', () => {
  assert.ok(supportsCapability('dall-e-3', 'image'));
  assert.ok(supportsCapability('gpt-image-1', 'image'));
  assert.ok(supportsCapability('black-forest-labs/flux-1.1-pro', 'image'));
  assert.ok(supportsCapability('gemini-3.1-flash-lite-image', 'image'));
  assert.ok(supportsCapability('gemini-nano-banana-2.1', 'image'));
  assert.equal(supportsCapability('nvidia/nemotron-3.5-lightning-30b-a3b', 'image'), false);
});

test('resolveModelCapabilities reconhece modelos de vídeo', () => {
  assert.ok(supportsCapability('veo-3.1-generate-preview', 'video'));
  assert.ok(supportsCapability('gemini-omni-1.2-flash', 'video'));
  assert.ok(supportsCapability('kling-v2', 'video'));
  assert.equal(supportsCapability('gpt-4o-mini', 'video'), false);
});

test('resolveModelCapabilities reconhece embeddings', () => {
  assert.deepEqual(resolveModelCapabilities('text-embedding-3-large'), ['embedding']);
  assert.deepEqual(resolveModelCapabilities('bge-m3'), ['embedding']);
});

test('isGeminiImageModelName distingue modelos Gemini de imagem', () => {
  assert.equal(isGeminiImageModelName('gemini-3.1-flash-lite-image'), true);
  assert.equal(isGeminiImageModelName('gemini-nano-banana-2.1'), true);
  assert.equal(isGeminiImageModelName('gemini-4-hydrogen'), false);
  assert.equal(isGeminiImageModelName('nvidia/nemotron-3.5-lightning-30b-a3b'), false);
});

test('isDeprecatedModelName marca EOL conhecidos sem afetar modelos atuais', () => {
  assert.equal(isDeprecatedModelName('meta/llama-3.1-8b-instruct'), true);
  assert.equal(isDeprecatedModelName('nvidia/minimaxai/minimax-m3.1-flash'), true);
  assert.equal(isDeprecatedModelName('nvidia/nemotron-3.5-lightning-30b-a3b'), false);
  assert.equal(isDeprecatedModelName('gpt-4o-mini'), false);
  assert.equal(isDeprecatedModelName(''), false);
});
