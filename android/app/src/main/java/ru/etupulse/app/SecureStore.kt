package ru.etupulse.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Шифрованное хранилище чувствительных строк (cookie сессий) в SharedPreferences
 * поверх AndroidKeyStore (AES-256-GCM, без внешних зависимостей).
 */
class SecureStore(context: Context) {

    private val prefs = context.getSharedPreferences("etu_pulse_session", Context.MODE_PRIVATE)

    companion object {
        private const val KEY_ALIAS = "etupulse_session_aes_key"
        private const val KEYSTORE_TYPE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val PREFIX = "enc1:"
        private const val IV_LEN = 12
        private const val TAG_BITS = 128
    }

    fun get(key: String): String? {
        val raw = prefs.getString(key, null)?.takeIf { it.isNotBlank() } ?: return null
        if (!raw.startsWith(PREFIX)) {
            // Прозрачная миграция устаревшего открытого значения.
            set(key, raw)
            return raw
        }
        return runCatching {
            val payload = Base64.decode(raw.removePrefix(PREFIX), Base64.NO_WRAP)
            if (payload.size <= IV_LEN) return@runCatching null
            val iv = payload.copyOfRange(0, IV_LEN)
            val ct = payload.copyOfRange(IV_LEN, payload.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(TAG_BITS, iv))
            val plain = cipher.doFinal(ct)
            String(plain, StandardCharsets.UTF_8).takeIf { it.isNotBlank() }
        }.getOrElse {
            // Если ключ пересоздан/повреждён — считаем сессию отсутствующей.
            prefs.edit().remove(key).apply()
            null
        }
    }

    fun set(key: String, value: String?) {
        if (value.isNullOrBlank()) {
            prefs.edit().remove(key).apply()
            return
        }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ct = cipher.doFinal(value.toByteArray(StandardCharsets.UTF_8))
        val out = ByteArray(iv.size + ct.size)
        System.arraycopy(iv, 0, out, 0, iv.size)
        System.arraycopy(ct, 0, out, iv.size, ct.size)
        val encoded = PREFIX + Base64.encodeToString(out, Base64.NO_WRAP)
        prefs.edit().putString(key, encoded).apply()
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE_TYPE).apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_TYPE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        gen.init(spec)
        return gen.generateKey()
    }
}
