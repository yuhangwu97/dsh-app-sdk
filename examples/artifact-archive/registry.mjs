import { createHash } from 'node:crypto';

const MANIFEST_TYPE = 'application/vnd.oci.image.manifest.v1+json';
const TITLE = 'org.opencontainers.image.title';
const REQUEST_TIMEOUT_MS = 30_000;
const EMPTY_CONFIG = Buffer.from('{}');
const EMPTY_CONFIG_DESCRIPTOR = {
  mediaType: 'application/vnd.oci.empty.v1+json',
  digest: digestOf(EMPTY_CONFIG),
  size: EMPTY_CONFIG.length,
};
const REPOSITORY_COMPONENT = '[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
const REPOSITORY_NAME = new RegExp(`^${REPOSITORY_COMPONENT}(?:/${REPOSITORY_COMPONENT})*$`);
const activePublishes = new Set();

function digestOf(content) {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

function registryOrigin(value) {
  if (!/^https?:\/\/[^/?#@\\\s]+\/?$/.test(value)) {
    throw new Error('DSH_OCI_REGISTRY must be a registry root URL without credentials');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('DSH_OCI_REGISTRY is not a valid URL');
  }
  const loopback = /^127(?:\.\d{1,3}){3}$/.test(url.hostname) || url.hostname === '[::1]';
  if (url.protocol === 'http:' && !loopback) {
    throw new Error('DSH_OCI_REGISTRY requires HTTPS unless the host is a literal loopback address');
  }
  return url.origin;
}

function describeArtifact({ name, bytes, sha256 } = {}) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[/\\\x00-\x1f\x7f]/.test(name)) {
    throw new Error('Artifact name must be a file name');
  }
  if (!Number.isSafeInteger(bytes) || bytes < 0 || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
    throw new Error('Artifact requires a byte count and a 64-digit SHA-256 hex value');
  }
  const tag = `sha256-${sha256}`;
  const blobDigest = `sha256:${sha256.toLowerCase()}`;
  const annotations = { [TITLE]: name };
  const manifest = Buffer.from(JSON.stringify({
    schemaVersion: 2,
    mediaType: MANIFEST_TYPE,
    artifactType: 'application/vnd.dsh.artifact.v1',
    config: EMPTY_CONFIG_DESCRIPTOR,
    layers: [{
      mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
      digest: blobDigest,
      size: bytes,
      annotations,
    }],
    annotations,
  }));
  return { manifest, manifestDigest: digestOf(manifest), blobDigest, bytes, tag };
}

function requireStatus(response, expected, operation) {
  if (response.status !== expected) {
    throw new Error(`OCI registry ${operation} returned HTTP ${response.status}`);
  }
}

function verifyDigestHeader(response, digest) {
  const reported = response.headers.get('docker-content-digest');
  if (reported !== null && reported !== digest) {
    throw new Error('OCI registry returned an unexpected Docker-Content-Digest');
  }
}

async function verifyBody(response, bytes, digest, original, label, signal) {
  verifyDigestHeader(response, digest);
  const encoding = response.headers.get('content-encoding');
  if (!response.body || (encoding && encoding.toLowerCase() !== 'identity')) {
    throw new Error(`OCI registry ${label} response lacks an identity-encoded body`);
  }
  const reader = response.body.getReader();
  const hash = createHash('sha256');
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read().catch(() => {
        throw new Error(`OCI registry ${label} read ${signal.aborted ? 'was aborted or timed out' : 'failed'}`);
      });
      if (done) break;
      const end = offset + value.byteLength;
      if (end > bytes) throw new Error(`OCI registry ${label} exceeds the expected byte count`);
      if (original) {
        const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        if (!chunk.equals(original.subarray(offset, end))) {
          throw new Error(`OCI registry ${label} differs from the expected bytes`);
        }
      }
      hash.update(value);
      offset = end;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== bytes || `sha256:${hash.digest('hex')}` !== digest) {
    throw new Error(`OCI registry ${label} does not match the expected size and SHA-256`);
  }
}

function writeBody(content = Buffer.alloc(0), mediaType = 'application/octet-stream') {
  return {
    // A one-shot body also prevents fetch from replaying the write on a 421 response.
    body: new ReadableStream({
      start(controller) {
        if (content.length > 0) controller.enqueue(content);
        controller.close();
      },
    }),
    duplex: 'half',
    headers: {
      'Content-Length': String(content.length),
      'Content-Type': mediaType,
    },
  };
}

export function createRegistry() {
  const origin = registryOrigin(process.env.DSH_OCI_REGISTRY ?? '');
  const repository = process.env.DSH_OCI_REPOSITORY ?? '';
  const bearer = process.env.DSH_OCI_BEARER;
  if (repository.length > 255 || !REPOSITORY_NAME.test(repository)) {
    throw new Error('DSH_OCI_REPOSITORY must be a valid OCI repository name');
  }
  if (bearer && !/^[A-Za-z0-9._~+/-]+=*$/.test(bearer)) {
    throw new Error('DSH_OCI_BEARER must be a valid bearer token');
  }
  const target = `${origin}/${repository}`;
  const repositoryApi = `${origin}/v2/${repository}`;
  const uploadPath = `/v2/${repository}/blobs/uploads/`;
  const uploadStart = `${origin}${uploadPath}`;

  async function request(url, operation, signal, inspect, options = {}) {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const headers = { 'Accept-Encoding': 'identity', ...options.headers };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    let response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
        signal: requestSignal,
        cache: 'no-store',
        redirect: 'error',
      });
    } catch {
      const reason = timeout.aborted ? 'timed out' : signal?.aborted ? 'was aborted' : 'failed';
      throw new Error(`OCI registry ${operation} ${reason}`);
    }
    try {
      return await inspect(response, requestSignal);
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  async function verifyBlob(digest, bytes, signal, original) {
    await request(`${repositoryApi}/blobs/${digest}`, 'blob GET', signal, async (response, requestSignal) => {
      requireStatus(response, 200, 'blob GET');
      await verifyBody(response, bytes, digest, original, 'blob', requestSignal);
    });
  }

  async function lookupArchive(archive, signal, original) {
    const { manifest, manifestDigest, blobDigest, bytes, tag } = archive;
    const found = await request(`${repositoryApi}/manifests/${tag}`, 'manifest GET', signal, async (response, requestSignal) => {
      if (response.status === 404) return false;
      requireStatus(response, 200, 'manifest GET');
      await verifyBody(response, manifest.length, manifestDigest, manifest, `manifest for ${tag}`, requestSignal);
      return true;
    }, { headers: { Accept: MANIFEST_TYPE } });
    if (!found) return null;
    await verifyBlob(EMPTY_CONFIG_DESCRIPTOR.digest, EMPTY_CONFIG.length, signal, EMPTY_CONFIG);
    await verifyBlob(blobDigest, bytes, signal, original);
    return { target, manifestDigest, blobDigest, bytes, tag };
  }

  function uploadUrl(location, digest) {
    if (!location || /[\s\\#]/.test(location)) {
      throw new Error('OCI registry returned an invalid upload Location');
    }
    let url;
    try {
      url = new URL(location, uploadStart);
    } catch {
      throw new Error('OCI registry returned an invalid upload Location');
    }
    if (url.origin !== origin || url.username || url.password || !url.pathname.startsWith(uploadPath)
      || !/^[A-Za-z0-9._~-]+$/.test(url.pathname.slice(uploadPath.length)) || url.searchParams.has('digest')) {
      throw new Error('OCI registry upload Location is outside the expected upload session or already has a digest');
    }
    const queryPrefix = url.search ? `${url.search}&` : '?';
    url.search = `${queryPrefix}digest=${encodeURIComponent(digest)}`;
    return url;
  }

  async function uploadBlob(content, digest, signal) {
    const location = await request(uploadStart, 'blob upload POST', signal, (response) => {
      requireStatus(response, 202, 'blob upload POST');
      return uploadUrl(response.headers.get('location'), digest);
    }, { method: 'POST', ...writeBody() });
    await request(location, 'blob upload PUT', signal, (response) => {
      requireStatus(response, 201, 'blob upload PUT');
      verifyDigestHeader(response, digest);
    }, { method: 'PUT', ...writeBody(content) });
  }

  async function recover(archive, content, signal, cause) {
    try {
      const receipt = await lookupArchive(archive, signal, content);
      if (receipt) return receipt;
    } catch {
      // A failed read cannot establish the result of the write.
    }
    const error = new Error('OCI registry write result is unknown. Resolve it by looking up the artifact receipt.', { cause });
    error.code = 'REGISTRY_UNCERTAIN';
    throw error;
  }

  return {
    target,
    async lookup(artifact, signal) {
      return lookupArchive(describeArtifact(artifact), signal);
    },
    async publish(artifact, content, signal) {
      const archive = describeArtifact(artifact);
      if (!Buffer.isBuffer(content) || content.length !== archive.bytes || digestOf(content) !== archive.blobDigest) {
        throw new Error('Artifact content must be a Buffer matching the declared size and SHA-256');
      }
      const publishKey = `${target}:${archive.tag}`;
      if (activePublishes.has(publishKey)) throw new Error('OCI registry publish is already in progress for this tag');
      activePublishes.add(publishKey);
      try {
        const existing = await lookupArchive(archive, signal, content);
        if (existing) return existing;
        if (signal?.aborted) throw new Error('OCI registry publish was aborted before writing');

        try {
          await uploadBlob(EMPTY_CONFIG, EMPTY_CONFIG_DESCRIPTOR.digest, signal);
          await uploadBlob(content, archive.blobDigest, signal);
          const current = await lookupArchive(archive, signal, content);
          if (current) return current;

          const body = writeBody(archive.manifest, MANIFEST_TYPE);
          body.headers['If-None-Match'] = '*';
          await request(`${repositoryApi}/manifests/${archive.tag}`, 'manifest PUT', signal, (response) => {
            requireStatus(response, 201, 'manifest PUT');
            verifyDigestHeader(response, archive.manifestDigest);
          }, { method: 'PUT', ...body });

          const receipt = await lookupArchive(archive, signal, content);
          if (receipt) return receipt;
          throw new Error('OCI registry manifest was absent after the write');
        } catch (cause) {
          return await recover(archive, content, signal, cause);
        }
      } finally {
        activePublishes.delete(publishKey);
      }
    },
  };
}
