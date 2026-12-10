import crypto from 'node:crypto';
import WebSocket from 'ws';
import type { TtsSynthesisOutput } from './doubao.js';

const EDGE_TRUSTED_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Lightweight Microsoft Edge Read-Aloud WebSocket TTS client.
 * Requires outbound internet access to speech.platform.bing.com.
 */
export async function synthesizeWithEdgeTts(
  text: string,
  voice = 'zh-CN-XiaoxiaoNeural',
  speedRatio = 1.0,
  timeoutMs = 12000,
  abortSignal?: AbortSignal,
): Promise<TtsSynthesisOutput> {
  if (abortSignal?.aborted) {
    throw new Error('Pipeline run cancelled');
  }

  const connectionId = crypto.randomBytes(16).toString('hex');
  const url = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TRUSTED_TOKEN}&ConnectionId=${connectionId}`;
  const ratePct = Math.round((speedRatio - 1) * 100);
  const rateStr = `${ratePct >= 0 ? '+' : ''}${ratePct}%`;

  return new Promise<TtsSynthesisOutput>((resolve, reject) => {
    const audioParts: Buffer[] = [];
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      abortSignal?.removeEventListener('abort', onAbort);
    };
    const settleResolve = (output: TtsSynthesisOutput) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(output);
    };
    const settleReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const ws = new WebSocket(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
      },
    });

    // Register error/close handlers immediately before any terminate() call can trigger an error event
    ws.on('error', (err) => {
      settleReject(err);
    });

    ws.on('close', () => {
      if (!settled) {
        settleReject(new Error('Edge TTS WebSocket closed before synthesis completed'));
      }
    });

    const onAbort = () => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      settleReject(new Error('Pipeline run cancelled'));
    };

    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      settleReject(new Error('Edge TTS WebSocket timed out'));
    }, timeoutMs);

    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
        return;
      }
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    ws.on('open', () => {
      if (settled || abortSignal?.aborted) return;
      const configMsg =
        `X-Timestamp:${new Date().toISOString()}\r\n` +
        `Content-Type:application/json; charset=utf-8\r\n` +
        `Path:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: {
                  sentenceBoundaryEnabled: 'false',
                  wordBoundaryEnabled: 'false',
                },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
              },
            },
          },
        });
      ws.send(configMsg);

      const reqId = crypto.randomBytes(16).toString('hex');
      const ssml =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>` +
        `<voice name='${voice}'><prosody pitch='+0Hz' rate='${rateStr}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
      const ssmlMsg =
        `X-RequestId:${reqId}\r\n` +
        `Content-Type:application/ssml+xml\r\n` +
        `X-Timestamp:${new Date().toISOString()}\r\n` +
        `Path:ssml\r\n\r\n` +
        ssml;
      ws.send(ssmlMsg);
    });

    ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      if (settled) return;
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (buf.length < 2) return;
        const headerLen = buf.readUInt16BE(0);
        const header = buf.subarray(2, 2 + headerLen).toString('utf8');
        if (header.includes('Path:audio')) {
          audioParts.push(buf.subarray(2 + headerLen));
        }
      } else {
        const msg = data.toString();
        if (msg.includes('Path:turn.end')) {
          ws.close();
          if (audioParts.length === 0) {
            settleReject(new Error('Edge TTS returned empty audio stream'));
          } else {
            settleResolve({
              audioBuffer: Buffer.concat(audioParts),
              extension: 'mp3',
            });
          }
        }
      }
    });
  });
}
