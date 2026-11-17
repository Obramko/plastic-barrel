import { generateKeyPairSync } from 'node:crypto';

/**
 * A service account key file shaped as Google Cloud gives it, with a key pair made for the test, so
 * no fixture holds a real-looking key.
 */
export function testKeyFile(email = 'cat-bot@catfarm.example'): {
  text: string;
  publicKey: string;
} {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    text: JSON.stringify({
      type: 'service_account',
      project_id: 'catfarm',
      private_key_id: 'test-key',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      client_email: email,
      client_id: '1',
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}
