# Copyright (c) 2025, Prince Canuma and contributors (mlx-audio).
# See LICENSE-mlx-audio.txt for the original MIT notice.
# Adapted from mlx-audio Qwen3-TTS input preparation (MIT) and Qwen3-TTS
# generate_icl_prompt(non_streaming_mode=False) (Apache-2.0).
# Upstream: https://github.com/Blaizzy/mlx-audio
#           https://github.com/QwenLM/Qwen3-TTS
# Keep reference encoding/token boundaries unchanged. This is text conditioning,
# not per-word synthesis or output chunk editing.
from typing import Tuple
import mlx.core as mx

def _prepare_icl_generation_inputs(
    self,
    text: str,
    ref_audio: mx.array,
    ref_text: str,
    language: str = "auto",
) -> Tuple[mx.array, mx.array, mx.array, mx.array]:
    """Prepare inputs for ICL (In-Context Learning) voice cloning.

    Matches the official Qwen3-TTS generate_icl_prompt structure:
    1. text_embed = text_projection(text_embeddings(ref_text_tokens + target_text_tokens)) + eos
    2. codec_embed = codec_bos + sum_of_all_codebook_embeddings(ref_codes)
    3. Align text and reference codec embeddings (upstream non_streaming_mode=False).

    Args:
        text: Target text to synthesize
        ref_audio: Reference audio waveform [samples]
        ref_text: Transcript of the reference audio
        language: Language code

    Returns:
        input_embeds: Input embeddings for prefill
        trailing_text_hidden: Remaining text embeddings for generation
        tts_pad_embed: Padding embedding
        ref_codes: Reference codes [1, num_quantizers, ref_time]
    """
    if self.tokenizer is None:
        raise ValueError("Tokenizer not loaded. Call post_load_hook first.")

    config = self.config.talker_config

    ref_codes = None
    ref_text_ids = None
    ref_audio_fingerprint = (ref_audio.size, float(ref_audio.sum()))
    cache_key = (ref_text, ref_audio_fingerprint)
    if cache_key in self._icl_cache:
        ref_codes, ref_text_ids = self._icl_cache[cache_key]

    # 1. Encode reference audio -> ref_codes [1, 16, ref_time]
    audio_for_spk = ref_audio  # Save original shape for speaker embedding
    if ref_codes is None:
        if ref_audio.ndim == 1:
            ref_audio = ref_audio[None, None, :]  # [1, 1, samples]
        elif ref_audio.ndim == 2:
            ref_audio = ref_audio[None, :]  # [1, 1, samples]
        ref_codes = self.speech_tokenizer.encode(ref_audio)  # [1, 16, ref_time]
        mx.eval(ref_codes)

    # 2. Tokenize ref_text and target_text separately
    # ref_text format: <|im_start|>assistant\n{ref_text}<|im_end|>\n
    if ref_text_ids is None:
        ref_chat = f"<|im_start|>assistant\n{ref_text}<|im_end|>\n"
        ref_ids = mx.array(self.tokenizer.encode(ref_chat))[None, :]
        # Pure ref text tokens: skip first 3 (role) and last 2 (<|im_end|>\n)
        ref_text_ids = ref_ids[:, 3:-2]

    if cache_key not in self._icl_cache:
        mx.eval(ref_text_ids)
        self._icl_cache[cache_key] = (ref_codes, ref_text_ids)

    # target_text format: <|im_start|>assistant\n{text}<|im_end|>\n<|im_start|>assistant\n
    target_chat = (
        f"<|im_start|>assistant\n{text}<|im_end|>\n<|im_start|>assistant\n"
    )
    target_ids = mx.array(self.tokenizer.encode(target_chat))[None, :]
    # Pure target text tokens: skip first 3 (role) and last 5 (trailing template)
    text_ids = target_ids[:, 3:-5]

    # 3. TTS special tokens
    tts_tokens = mx.array(
        [
            [
                self.config.tts_bos_token_id,
                self.config.tts_eos_token_id,
                self.config.tts_pad_token_id,
            ]
        ]
    )
    tts_embeds = self.talker.text_projection(
        self.talker.get_text_embeddings()(tts_tokens)
    )
    tts_bos_embed = tts_embeds[:, 0:1, :]
    tts_eos_embed = tts_embeds[:, 1:2, :]
    tts_pad_embed = tts_embeds[:, 2:3, :]

    # 4. Build text_embed: text_projection(text_embeddings(ref_tokens + target_tokens)) + eos
    combined_text_ids = mx.concatenate([ref_text_ids, text_ids], axis=1)
    text_embed = self.talker.text_projection(
        self.talker.get_text_embeddings()(combined_text_ids)
    )
    text_embed = mx.concatenate([text_embed, tts_eos_embed], axis=1)
    text_lens = text_embed.shape[1]

    # 5. Build codec_embed: codec_bos + sum_of_all_codebook_embeddings(ref_codes)
    # ref_codes shape: [1, 16, ref_time]
    first_cb_codes = ref_codes[:, 0, :]  # [1, ref_time]
    ref_codec_embed = self.talker.get_input_embeddings()(first_cb_codes)
    for i in range(config.num_code_groups - 1):
        cb_codes = ref_codes[:, i + 1, :]
        ref_codec_embed = (
            ref_codec_embed
            + self.talker.code_predictor.codec_embedding[i](cb_codes)
        )

    # Prepend codec_bos
    codec_bos_embed = self.talker.get_input_embeddings()(
        mx.array([[config.codec_bos_id]])
    )
    codec_embed_icl = mx.concatenate(
        [codec_bos_embed, ref_codec_embed], axis=1
    )  # [1, ref_time+1, hidden]
    codec_lens = codec_embed_icl.shape[1]

    # Qwen upstream generate_icl_prompt(non_streaming_mode=False).
    # This controls the input layout, not playback chunking.
    if text_lens > codec_lens:
        icl_input_embed = text_embed[:, :codec_lens] + codec_embed_icl
        trailing_text_hidden = text_embed[:, codec_lens:]
    else:
        pad_fill = mx.broadcast_to(tts_pad_embed, (1, codec_lens-text_lens, tts_pad_embed.shape[-1]))
        padded_text = mx.concatenate([text_embed, pad_fill], axis=1)
        icl_input_embed = padded_text + codec_embed_icl
        trailing_text_hidden = tts_pad_embed

    # 7. Language ID
    language_id = None
    if language.lower() != "auto" and config.codec_language_id:
        if language.lower() in config.codec_language_id:
            language_id = config.codec_language_id[language.lower()]

    # 8. Speaker embedding (ICL still uses x-vector)
    speaker_embed = None
    if self.speaker_encoder is not None:
        speaker_embed = self.extract_speaker_embedding(audio_for_spk)

    # 9. Build codec prefix (think/nothink + speaker + pad + bos)
    if language_id is None:
        codec_prefill = [
            config.codec_nothink_id,
            config.codec_think_bos_id,
            config.codec_think_eos_id,
        ]
    else:
        codec_prefill = [
            config.codec_think_id,
            config.codec_think_bos_id,
            language_id,
            config.codec_think_eos_id,
        ]

    codec_prefix_embed = self.talker.get_input_embeddings()(
        mx.array([codec_prefill])
    )
    codec_prefix_suffix = self.talker.get_input_embeddings()(
        mx.array([[config.codec_pad_id, config.codec_bos_id]])
    )

    if speaker_embed is not None:
        speaker_embed = speaker_embed.astype(codec_prefix_embed.dtype)
        codec_prefix_embed = mx.concatenate(
            [
                codec_prefix_embed,
                speaker_embed.reshape(1, 1, -1),
                codec_prefix_suffix,
            ],
            axis=1,
        )
    else:
        codec_prefix_embed = mx.concatenate(
            [codec_prefix_embed, codec_prefix_suffix], axis=1
        )

    # 10. Role embedding (first 3 tokens: <|im_start|>assistant\n)
    role_embed = self.talker.text_projection(
        self.talker.get_text_embeddings()(target_ids[:, :3])
    )

    # 11. Build pad/bos prefix (text side overlaid with codec prefix[:-1])
    pad_count = codec_prefix_embed.shape[1] - 2
    pad_embeds = mx.broadcast_to(
        tts_pad_embed, (1, pad_count, tts_pad_embed.shape[-1])
    )
    combined_prefix = mx.concatenate([pad_embeds, tts_bos_embed], axis=1)
    combined_prefix = combined_prefix + codec_prefix_embed[:, :-1, :]

    # 12. Full input_embeds: role + codec_prefix + icl_embed
    input_embeds = mx.concatenate(
        [role_embed, combined_prefix, icl_input_embed], axis=1
    )

    return input_embeds, trailing_text_hidden, tts_pad_embed, ref_codes


def generate_conversation(model, *, wave_data, ref_text, options):
    """Use one accepted ICL path for every full utterance; restore on close/error.

    No style instructions are appended to clone text. Audio-only references keep
    the model's audio-only path. No installed dependency is monkey-patched.
    """
    from types import MethodType
    names = ('_prepare_icl_generation_inputs', '_generate_icl')
    prior = {name: (name in vars(model), getattr(model, name)) for name in names}
    original_generate_icl = prior['_generate_icl'][1]

    def generate_icl(**kwargs):
        # mlx-audio 0.6.8 clamps this to >=1.5 in generate(). Restore the
        # checkpoint's 1.05 here, at the actual sampler entry, not just its API.
        kwargs['repetition_penalty'] = 1.05
        yield from original_generate_icl(**kwargs)

    try:
        model._prepare_icl_generation_inputs = MethodType(_prepare_icl_generation_inputs, model)
        model._generate_icl = generate_icl
        yield from model.generate(**dict(options, temperature=0.9, top_k=50, top_p=1.0,
                                       repetition_penalty=1.05),
                                  ref_audio=wave_data, ref_text=ref_text or None,
                                  lang_code='Chinese')
    finally:
        for name, (owned, method) in prior.items():
            if owned:
                setattr(model, name, method)
            else:
                delattr(model, name)
