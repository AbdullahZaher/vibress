import { FastifyInstance } from "fastify";
import {
  CreateStorageConfigurationInputSchema,
  UpdateStorageConfigurationInputSchema,
  InitiateDirectUploadInputSchema,
  CompleteDirectUploadInputSchema,
  InitiateMultipartUploadInputSchema,
  SignMultipartPartInputSchema,
  CompleteMultipartUploadInputSchema,
} from "@vibress/api-contracts";
import { storageService, mediaService } from "../services";
import {
  requireStaffSession,
  requirePermission,
  validateOrigin,
} from "../middleware/auth";
import {
  DEFAULT_MEDIA_LIMITS,
  validateAndDetectFile,
  validateMediaMetadata,
} from "@vibress/media";
import {
  hasObjectBufferSupport,
  StorageProvider,
} from "@vibress/storage-core";
import crypto from "node:crypto";
import { rateLimitConfig } from "../constants/rate-limits";

type CodedError = Error & { code?: string };

function asCodedError(err: unknown): CodedError {
  if (err instanceof Error) return err as CodedError;
  return new Error(
    typeof err === "string" ? err : "Unknown error",
  ) as CodedError;
}

function maxBytesForAssetType(assetType: string): number {
  if (assetType === "image") return DEFAULT_MEDIA_LIMITS.maxImageSize;
  if (assetType === "audio") return DEFAULT_MEDIA_LIMITS.maxAudioSize;
  if (assetType === "video") return DEFAULT_MEDIA_LIMITS.maxVideoSize;
  return DEFAULT_MEDIA_LIMITS.maxFileSize;
}

function codedError(code: string, message: string): CodedError {
  const err = new Error(message) as CodedError;
  err.code = code;
  return err;
}

/**
 * Reads the leading bytes of a completed upload for magic-byte validation.
 * Fails closed: when no provider read path exists (or the read fails) the
 * upload is rejected instead of being registered unverified.
 */
async function readObjectHead(
  provider: StorageProvider,
  key: string,
): Promise<Buffer> {
  if (provider.getSignedUrl) {
    const downloadUrl = await provider.getSignedUrl(key, {
      operation: "get",
      expiresInSeconds: 60,
    });
    const rangeRes = await fetch(downloadUrl, {
      headers: { Range: "bytes=0-512" },
    });
    if (!rangeRes.ok) {
      throw codedError(
        "STORAGE_SIGNATURE_UNAVAILABLE",
        `Storage provider returned HTTP ${rangeRes.status} while reading the uploaded object`,
      );
    }
    return Buffer.from(await rangeRes.arrayBuffer());
  }

  if (hasObjectBufferSupport(provider)) {
    const buffer = await provider.getObjectBuffer(key);
    if (!buffer) {
      throw codedError(
        "STORAGE_SIGNATURE_UNAVAILABLE",
        "Storage provider returned no content for the uploaded object",
      );
    }
    return buffer.subarray(0, 512);
  }

  throw codedError(
    "STORAGE_SIGNATURE_UNSUPPORTED",
    "Active storage provider cannot read the uploaded object for signature verification",
  );
}

type StorageConnectionTestBody = {
  id?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  credentials?: { accessKeyId?: string; secretAccessKey?: string };
  providerType?: string;
  region?: string;
  bucket?: string;
  endpoint?: string;
  publicBaseUrl?: string;
  forcePathStyle?: boolean;
};

// Access the storage service's internal repository (used for upload session lifecycle)
function storageRepoOf(svc: typeof storageService) {
  return (
    svc as unknown as {
      storageRepo: import("@vibress/storage-domain").DrizzleStorageRepository;
    }
  ).storageRepo;
}
function mediaRepoOf(svc: typeof mediaService) {
  return (
    svc as unknown as {
      mediaRepo: import("@vibress/media").DrizzleMediaRepository;
    }
  ).mediaRepo;
}

export async function storageRoutes(fastify: FastifyInstance) {
  // List storage configurations
  fastify.get("/storage/configurations", {
    preHandler: [requireStaffSession, requirePermission("storage.read")],
    handler: async (req, reply) => {
      const configs = await storageService.listConfigurations();
      const sanitized = configs.map((c) => ({
        id: c.id,
        name: c.name,
        providerType: c.providerType,
        endpoint: c.endpoint,
        region: c.region,
        bucket: c.bucket,
        publicBaseUrl: c.publicBaseUrl,
        forcePathStyle: c.forcePathStyle,
        isActive: c.isActive,
        hasCredentials: !!c.encryptedCredentials,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      }));

      return reply.status(200).send({ configurations: sanitized });
    },
  });

  // Create storage configuration
  fastify.post("/storage/configurations", {
    preHandler: [
      requireStaffSession,
      requirePermission("storage.manage"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const parseResult = CreateStorageConfigurationInputSchema.safeParse(
        req.body,
      );
      if (!parseResult.success) {
        return reply.status(400).send({
          errors: [
            {
              code: "VALIDATION_ERROR",
              message: parseResult.error.issues[0]?.message || "Invalid input",
              requestId: req.id,
            },
          ],
        });
      }

      const { accessKeyId, secretAccessKey, ...rest } = parseResult.data;
      const config = await storageService.createConfiguration(
        {
          ...rest,
          credentials: { accessKeyId, secretAccessKey },
        },
        req.user!.id,
      );

      return reply.status(201).send({
        configuration: {
          id: config.id,
          name: config.name,
          providerType: config.providerType,
          endpoint: config.endpoint,
          region: config.region,
          bucket: config.bucket,
          publicBaseUrl: config.publicBaseUrl,
          forcePathStyle: config.forcePathStyle,
          isActive: config.isActive,
          hasCredentials: true,
          createdAt: config.createdAt,
          updatedAt: config.updatedAt,
        },
      });
    },
  });

  // Update storage configuration
  fastify.patch("/storage/configurations/:id", {
    preHandler: [
      requireStaffSession,
      requirePermission("storage.manage"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const { id } = req.params as { id: string };
      const parseResult = UpdateStorageConfigurationInputSchema.safeParse(
        req.body,
      );
      if (!parseResult.success) {
        return reply.status(400).send({
          errors: [
            {
              code: "VALIDATION_ERROR",
              message: parseResult.error.issues[0]?.message || "Invalid input",
              requestId: req.id,
            },
          ],
        });
      }

      const { accessKeyId, secretAccessKey, ...rest } = parseResult.data;
      const credentials: Record<string, string> = {};
      if (accessKeyId) credentials.accessKeyId = accessKeyId;
      if (secretAccessKey) credentials.secretAccessKey = secretAccessKey;

      try {
        const updated = await storageService.updateConfiguration(
          id,
          {
            ...rest,
            credentials:
              Object.keys(credentials).length > 0 ? credentials : undefined,
          },
          req.user!.id,
        );

        return reply.status(200).send({
          configuration: {
            id: updated.id,
            name: updated.name,
            providerType: updated.providerType,
            endpoint: updated.endpoint,
            region: updated.region,
            bucket: updated.bucket,
            publicBaseUrl: updated.publicBaseUrl,
            forcePathStyle: updated.forcePathStyle,
            isActive: updated.isActive,
            hasCredentials: !!updated.encryptedCredentials,
            createdAt: updated.createdAt,
            updatedAt: updated.updatedAt,
          },
        });
      } catch (err) {
        const e = asCodedError(err);
        if (e.code === "STORAGE_CONFIGURATION_NOT_FOUND") {
          return reply.status(404).send({
            errors: [
              {
                code: "STORAGE_CONFIGURATION_NOT_FOUND",
                message: e.message,
                requestId: req.id,
              },
            ],
          });
        }
        throw err;
      }
    },
  });

  // Test connection
  fastify.post("/storage/test", {
    preHandler: [
      requireStaffSession,
      requirePermission("storage.manage"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const body = (req.body ?? {}) as StorageConnectionTestBody;
      try {
        const input: Parameters<typeof storageService.testConnection>[0] =
          "id" in body && body.id
            ? { id: body.id }
            : ({
                ...body,
                credentials: {
                  accessKeyId:
                    body.accessKeyId || body.credentials?.accessKeyId,
                  secretAccessKey:
                    body.secretAccessKey || body.credentials?.secretAccessKey,
                },
              } as Parameters<typeof storageService.testConnection>[0]);
        const result = await storageService.testConnection(input, req.user!.id);
        return reply.status(200).send({ result });
      } catch (err) {
        const e = asCodedError(err);
        return reply.status(400).send({
          errors: [
            {
              code: e.code || "STORAGE_CONNECTION_FAILED",
              message: e.message || "Connection test failed",
              requestId: req.id,
            },
          ],
        });
      }
    },
  });

  // Activate storage configuration
  fastify.post("/storage/configurations/:id/activate", {
    preHandler: [
      requireStaffSession,
      requirePermission("storage.manage"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const { id } = req.params as { id: string };
      try {
        const activated = await storageService.activateConfiguration(
          id,
          req.user!.id,
        );
        return reply.status(200).send({
          activeConfiguration: {
            id: activated.id,
            name: activated.name,
            providerType: activated.providerType,
            bucket: activated.bucket,
            isActive: true,
          },
        });
      } catch (err) {
        const e = asCodedError(err);
        return reply.status(400).send({
          errors: [
            {
              code: e.code || "STORAGE_CONFIGURATION_INVALID",
              message: e.message || "Activation failed",
              requestId: req.id,
            },
          ],
        });
      }
    },
  });

  // Delete configuration
  fastify.delete("/storage/configurations/:id", {
    preHandler: [
      requireStaffSession,
      requirePermission("storage.manage"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const { id } = req.params as { id: string };
      try {
        await storageService.deleteConfiguration(id, req.user!.id);
        return reply.status(200).send({ success: true });
      } catch (err) {
        const e = asCodedError(err);
        if (e.code === "STORAGE_PROVIDER_IN_USE") {
          return reply.status(409).send({
            errors: [
              {
                code: "STORAGE_PROVIDER_IN_USE",
                message: e.message,
                requestId: req.id,
              },
            ],
          });
        }
        if (e.code === "STORAGE_CONFIGURATION_NOT_FOUND") {
          return reply.status(404).send({
            errors: [
              {
                code: "STORAGE_CONFIGURATION_NOT_FOUND",
                message: e.message,
                requestId: req.id,
              },
            ],
          });
        }
        throw err;
      }
    },
  });

  // Direct Upload: Initiate
  fastify.post("/media/uploads/direct/initiate", {
    config: rateLimitConfig(60),
    preHandler: [
      requireStaffSession,
      requirePermission("media.upload"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const parseResult = InitiateDirectUploadInputSchema.safeParse(req.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          errors: [
            {
              code: "VALIDATION_ERROR",
              message: parseResult.error.issues[0]?.message || "Invalid input",
              requestId: req.id,
            },
          ],
        });
      }

      // Pre-validate file metadata (size, mime safety, extension) without dummy buffers
      const inputData = parseResult.data;
      try {
        validateMediaMetadata(
          inputData.originalFilename,
          inputData.declaredMime,
          inputData.expectedSize,
        );
      } catch (validationErr) {
        const ve = asCodedError(validationErr);
        return reply.status(400).send({
          errors: [
            {
              code: ve.code || "MEDIA_INVALID_FILE",
              message: ve.message,
              requestId: req.id,
            },
          ],
        });
      }

      const result = await storageService.withActiveProvider(async (provider, storageConfigurationId) => {
        if (!storageConfigurationId || !provider.getCapabilities().directUpload || !provider.createSignedUploadUrl) {
          return { unsupported: provider.name } as const;
        }

        const storageKey = `media/${crypto.randomUUID()}/${inputData.originalFilename.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
        const signed = await provider.createSignedUploadUrl({
          key: storageKey,
          contentType: inputData.declaredMime,
          expiresInSeconds: 900,
        });
        const session = await storageRepoOf(storageService).createUploadSession({
          actorId: req.user!.id,
          publicationId: req.publicationContext?.publicationId || "pub_default",
          storageConfigurationId,
          storageKey,
          originalFilename: inputData.originalFilename,
          declaredMime: inputData.declaredMime,
          expectedSize: inputData.expectedSize,
          assetType: inputData.assetType,
          expiresAt: signed.expiresAt,
        });
        return { payload: {
          uploadSessionId: session.id,
          uploadUrl: signed.uploadUrl,
          storageKey: signed.key,
          headers: signed.headers,
          expiresAt: signed.expiresAt,
        } } as const;
      });
      if (!result.payload) {
        return reply.status(400).send({ errors: [{
          code: "STORAGE_CAPABILITY_NOT_SUPPORTED",
          message: `Active storage provider '${result.unsupported}' does not support direct signed uploads. Use standard API upload.`,
          requestId: req.id,
        }] });
      }
      return reply.status(201).send(result.payload);
    },
  });

  // Direct Upload: Complete / Finalize
  fastify.post("/media/uploads/direct/complete", {
    config: rateLimitConfig(60),
    preHandler: [
      requireStaffSession,
      requirePermission("media.upload"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const parseResult = CompleteDirectUploadInputSchema.safeParse(req.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          errors: [
            {
              code: "VALIDATION_ERROR",
              message: parseResult.error.issues[0]?.message || "Invalid input",
              requestId: req.id,
            },
          ],
        });
      }

      const { uploadSessionId } = parseResult.data;
      const repo = storageRepoOf(storageService);
      const session = await repo.findUploadSessionById(uploadSessionId);

      if (!session) {
        return reply.status(404).send({
          errors: [
            {
              code: "STORAGE_UPLOAD_INVALID",
              message: "Upload session not found",
              requestId: req.id,
            },
          ],
        });
      }
      if (session.actorId !== req.user!.id) {
        return reply.status(403).send({
          errors: [
            {
              code: "FORBIDDEN",
              message: "Upload session belongs to another user",
              requestId: req.id,
            },
          ],
        });
      }
      if (session.state !== "pending") {
        return reply.status(400).send({
          errors: [
            {
              code: "STORAGE_UPLOAD_INVALID",
              message: `Session state is '${session.state}', expected 'pending'`,
              requestId: req.id,
            },
          ],
        });
      }
      if (session.expiresAt.getTime() < Date.now()) {
        await repo.updateUploadSessionState(uploadSessionId, "failed");
        return reply.status(400).send({
          errors: [
            {
              code: "STORAGE_UPLOAD_EXPIRED",
              message: "Upload session has expired",
              requestId: req.id,
            },
          ],
        });
      }

      const activeProvider = await storageService.resolveSessionProvider(session, req.publicationContext?.publicationId || "pub_default");
      if (!activeProvider) {
        return reply.status(409).send({ errors: [{
          code: "STORAGE_UPLOAD_DESTINATION_UNAVAILABLE",
          message: "This upload has no verifiable storage destination. Start a new upload.",
          requestId: req.id,
        }] });
      }
      const head = activeProvider.headObject
        ? await activeProvider.headObject(session.storageKey)
        : null;

      if (!head) {
        await repo.updateUploadSessionState(uploadSessionId, "failed");
        return reply.status(400).send({
          errors: [
            {
              code: "STORAGE_UPLOAD_INVALID",
              message: "Direct upload object missing in storage",
              requestId: req.id,
            },
          ],
        });
      }

      // Check size matches expected bounds
      if (head.size <= 0) {
        await repo.updateUploadSessionState(uploadSessionId, "failed");
        await activeProvider.delete(session.storageKey).catch(() => {});
        return reply.status(400).send({
          errors: [
            {
              code: "MEDIA_INVALID_FILE",
              message: "Direct uploaded file is zero bytes",
              requestId: req.id,
            },
          ],
        });
      }

      // The client-chosen signed URL can upload any size; enforce the declared
      // bound and the per-asset-type ceiling at completion.
      const maxAllowedBytes = Math.min(
        session.expectedSize,
        maxBytesForAssetType(session.assetType),
      );
      if (head.size > maxAllowedBytes) {
        await repo.updateUploadSessionState(uploadSessionId, "failed");
        await activeProvider.delete(session.storageKey).catch(() => {});
        return reply.status(400).send({
          errors: [
            {
              code: "MEDIA_TOO_LARGE",
              message: `Uploaded file is ${head.size} bytes; maximum allowed is ${maxAllowedBytes} bytes`,
              requestId: req.id,
            },
          ],
        });
      }

      // Signature verification is mandatory for every provider; an unreadable
      // object fails closed rather than being registered unverified.
      try {
        const headBuf = await readObjectHead(
          activeProvider,
          session.storageKey,
        );
        validateAndDetectFile({
          filename: session.originalFilename,
          buffer: headBuf,
          mimeType: session.declaredMime,
        });
      } catch (valErr) {
        const ve = asCodedError(valErr);
        await repo.updateUploadSessionState(uploadSessionId, "failed");
        await activeProvider.delete(session.storageKey).catch(() => {});
        return reply.status(400).send({
          errors: [
            {
              code: ve.code || "MEDIA_MIME_MISMATCH",
              message: `Direct upload signature verification failed: ${ve.message}`,
              requestId: req.id,
            },
          ],
        });
      }

      // Create MediaAsset record
      const assetId = session.storageKey.split("/")[1] || crypto.randomUUID();
      const ext = session.originalFilename.split(".").pop() || "";

      const mediaAsset = await mediaRepoOf(mediaService).create({
        id: assetId,
        publicationId: req.publicationContext?.publicationId || "pub_default",
        storageProvider: activeProvider.name,
        storageKey: session.storageKey,
        originalFilename: session.originalFilename,
        displayName: session.originalFilename,
        mimeType: head.contentType || session.declaredMime,
        extension: ext,
        sizeBytes: head.size,
        checksum: head.etag || crypto.randomUUID(),
        assetType: session.assetType,
        width: null,
        height: null,
        durationMs: null,
        metadata: null,
        uploadedBy: req.user!.id,
      });

      await repo.updateUploadSessionState(uploadSessionId, "verified");

      return reply.status(201).send({ media: mediaAsset });
    },
  });

  // Multipart Upload: Initiate
  fastify.post("/media/uploads/multipart/initiate", {
    config: rateLimitConfig(30),
    preHandler: [
      requireStaffSession,
      requirePermission("media.upload"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const parseResult = InitiateMultipartUploadInputSchema.safeParse(
        req.body,
      );
      if (!parseResult.success) {
        return reply.status(400).send({
          errors: [
            {
              code: "VALIDATION_ERROR",
              message: parseResult.error.issues[0]?.message || "Invalid input",
              requestId: req.id,
            },
          ],
        });
      }

      const inputData = parseResult.data;
      const result = await storageService.withActiveProvider(async (provider, storageConfigurationId) => {
        if (!storageConfigurationId || !provider.getCapabilities().multipartUpload || !provider.createMultipartUpload) {
          return { unsupported: provider.name } as const;
        }

        const storageKey = `media/${crypto.randomUUID()}/${inputData.originalFilename.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
        const { uploadId } = await provider.createMultipartUpload({
          key: storageKey,
          contentType: inputData.declaredMime,
        });
        try {
          const session = await storageRepoOf(storageService).createUploadSession({
            actorId: req.user!.id,
            publicationId: req.publicationContext?.publicationId || "pub_default",
            storageConfigurationId,
            storageKey,
            originalFilename: inputData.originalFilename,
            declaredMime: inputData.declaredMime,
            expectedSize: inputData.expectedSize,
            assetType: inputData.assetType,
            expiresAt: new Date(Date.now() + 86400 * 1000),
            multipartUploadId: uploadId,
          });
          return { payload: { uploadSessionId: session.id, uploadId, storageKey } } as const;
        } catch (error) {
          await provider.abortMultipartUpload?.({ key: storageKey, uploadId }).catch(() => {});
          throw error;
        }
      });
      if (!result.payload) {
        return reply.status(400).send({ errors: [{
          code: "STORAGE_CAPABILITY_NOT_SUPPORTED",
          message: `Active storage provider '${result.unsupported}' does not support multipart upload.`,
          requestId: req.id,
        }] });
      }
      return reply.status(201).send(result.payload);
    },
  });

  // Multipart Upload: Sign Part URL
  // A single 500 MB asset can legitimately need ~100 part URLs with 5 MB parts.
  fastify.post("/media/uploads/multipart/part-url", {
    config: rateLimitConfig(300),
    preHandler: [
      requireStaffSession,
      requirePermission("media.upload"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const parseResult = SignMultipartPartInputSchema.safeParse(req.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          errors: [
            {
              code: "VALIDATION_ERROR",
              message: parseResult.error.issues[0]?.message || "Invalid input",
              requestId: req.id,
            },
          ],
        });
      }

      const { uploadSessionId, partNumber } = parseResult.data;
      const repo = storageRepoOf(storageService);
      const session = await repo.findUploadSessionById(uploadSessionId);

      if (!session || !session.multipartUploadId) {
        return reply.status(404).send({
          errors: [
            {
              code: "STORAGE_MULTIPART_INVALID",
              message: "Multipart upload session not found",
              requestId: req.id,
            },
          ],
        });
      }
      if (session.actorId !== req.user!.id) {
        return reply.status(403).send({
          errors: [
            {
              code: "FORBIDDEN",
              message: "Session belongs to another user",
              requestId: req.id,
            },
          ],
        });
      }

      const activeProvider = await storageService.resolveSessionProvider(session, req.publicationContext?.publicationId || "pub_default");
      if (!activeProvider) {
        return reply.status(409).send({ errors: [{
          code: "STORAGE_UPLOAD_DESTINATION_UNAVAILABLE",
          message: "This upload has no verifiable storage destination. Start a new upload.",
          requestId: req.id,
        }] });
      }
      if (typeof activeProvider.getSignedPartUrl !== "function") {
        return reply.status(400).send({
          errors: [
            {
              code: "STORAGE_CAPABILITY_NOT_SUPPORTED",
              message: "Provider missing getSignedPartUrl",
              requestId: req.id,
            },
          ],
        });
      }

      const partResult = await activeProvider.getSignedPartUrl({
        key: session.storageKey,
        uploadId: session.multipartUploadId,
        partNumber,
        expiresInSeconds: 3600,
      });

      return reply.status(200).send(partResult);
    },
  });

  // Multipart Upload: Complete
  fastify.post("/media/uploads/multipart/complete", {
    config: rateLimitConfig(30),
    preHandler: [
      requireStaffSession,
      requirePermission("media.upload"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const parseResult = CompleteMultipartUploadInputSchema.safeParse(
        req.body,
      );
      if (!parseResult.success) {
        return reply.status(400).send({
          errors: [
            {
              code: "VALIDATION_ERROR",
              message: parseResult.error.issues[0]?.message || "Invalid input",
              requestId: req.id,
            },
          ],
        });
      }

      const { uploadSessionId, parts } = parseResult.data;
      const repo = storageRepoOf(storageService);
      const session = await repo.findUploadSessionById(uploadSessionId);

      if (!session || !session.multipartUploadId) {
        return reply.status(404).send({
          errors: [
            {
              code: "STORAGE_MULTIPART_INVALID",
              message: "Multipart upload session not found",
              requestId: req.id,
            },
          ],
        });
      }
      if (session.actorId !== req.user!.id) {
        return reply.status(403).send({
          errors: [
            {
              code: "FORBIDDEN",
              message: "Upload session belongs to another user",
              requestId: req.id,
            },
          ],
        });
      }
      if (session.state !== "pending") {
        return reply.status(400).send({
          errors: [
            {
              code: "STORAGE_UPLOAD_INVALID",
              message: `Session state is '${session.state}', expected 'pending'`,
              requestId: req.id,
            },
          ],
        });
      }
      if (session.expiresAt.getTime() < Date.now()) {
        await repo.updateUploadSessionState(uploadSessionId, "failed");
        return reply.status(400).send({
          errors: [
            {
              code: "STORAGE_UPLOAD_EXPIRED",
              message: "Upload session has expired",
              requestId: req.id,
            },
          ],
        });
      }

      const activeProvider = await storageService.resolveSessionProvider(session, req.publicationContext?.publicationId || "pub_default");
      if (!activeProvider) {
        return reply.status(409).send({ errors: [{
          code: "STORAGE_UPLOAD_DESTINATION_UNAVAILABLE",
          message: "This upload has no verifiable storage destination. Start a new upload.",
          requestId: req.id,
        }] });
      }
      if (typeof activeProvider.completeMultipartUpload !== "function") {
        return reply.status(400).send({
          errors: [
            {
              code: "STORAGE_CAPABILITY_NOT_SUPPORTED",
              message: "Provider missing completeMultipartUpload",
              requestId: req.id,
            },
          ],
        });
      }

      const storedObj = await activeProvider.completeMultipartUpload({
        key: session.storageKey,
        uploadId: session.multipartUploadId,
        parts,
      });

      // Check size > 0
      if (storedObj.size <= 0) {
        await repo.updateUploadSessionState(uploadSessionId, "failed");
        await activeProvider.delete(session.storageKey).catch(() => {});
        return reply.status(400).send({
          errors: [
            {
              code: "MEDIA_INVALID_FILE",
              message: "Multipart uploaded file is zero bytes",
              requestId: req.id,
            },
          ],
        });
      }

      const maxAllowedBytes = Math.min(
        session.expectedSize,
        maxBytesForAssetType(session.assetType),
      );
      if (storedObj.size > maxAllowedBytes) {
        await repo.updateUploadSessionState(uploadSessionId, "failed");
        await activeProvider.delete(session.storageKey).catch(() => {});
        return reply.status(400).send({
          errors: [
            {
              code: "MEDIA_TOO_LARGE",
              message: `Uploaded file is ${storedObj.size} bytes; maximum allowed is ${maxAllowedBytes} bytes`,
              requestId: req.id,
            },
          ],
        });
      }

      // Signature verification is mandatory for every provider; an unreadable
      // object fails closed rather than being registered unverified.
      try {
        const headBuf = await readObjectHead(
          activeProvider,
          session.storageKey,
        );
        validateAndDetectFile({
          filename: session.originalFilename,
          buffer: headBuf,
          mimeType: session.declaredMime,
        });
      } catch (valErr) {
        const ve = asCodedError(valErr);
        await repo.updateUploadSessionState(uploadSessionId, "failed");
        await activeProvider.delete(session.storageKey).catch(() => {});
        return reply.status(400).send({
          errors: [
            {
              code: ve.code || "MEDIA_MIME_MISMATCH",
              message: `Multipart upload signature verification failed: ${ve.message}`,
              requestId: req.id,
            },
          ],
        });
      }

      const assetId = session.storageKey.split("/")[1] || crypto.randomUUID();
      const ext = session.originalFilename.split(".").pop() || "";

      const mediaAsset = await mediaRepoOf(mediaService).create({
        id: assetId,
        publicationId: req.publicationContext?.publicationId || "pub_default",
        storageProvider: activeProvider.name,
        storageKey: session.storageKey,
        originalFilename: session.originalFilename,
        displayName: session.originalFilename,
        mimeType: storedObj.contentType || session.declaredMime,
        extension: ext,
        sizeBytes: storedObj.size || session.expectedSize,
        checksum: storedObj.etag || crypto.randomUUID(),
        assetType: session.assetType,
        width: null,
        height: null,
        durationMs: null,
        metadata: null,
        uploadedBy: req.user!.id,
      });

      await repo.updateUploadSessionState(uploadSessionId, "verified");

      return reply.status(201).send({ media: mediaAsset });
    },
  });

  // Multipart Upload: Abort
  fastify.post("/media/uploads/multipart/abort", {
    config: rateLimitConfig(60),
    preHandler: [
      requireStaffSession,
      requirePermission("media.upload"),
      validateOrigin,
    ],
    handler: async (req, reply) => {
      const { uploadSessionId } = req.body as { uploadSessionId: string };
      const repo = storageRepoOf(storageService);
      const session = await repo.findUploadSessionById(uploadSessionId);

      if (!session || !session.multipartUploadId) {
        return reply.status(404).send({
          errors: [
            {
              code: "STORAGE_MULTIPART_INVALID",
              message: "Multipart upload session not found",
              requestId: req.id,
            },
          ],
        });
      }

      if (session.actorId !== req.user!.id) {
        return reply.status(403).send({
          errors: [
            {
              code: "FORBIDDEN",
              message: "Upload session belongs to another user",
              requestId: req.id,
            },
          ],
        });
      }

      const activeProvider = await storageService.resolveSessionProvider(session, req.publicationContext?.publicationId || "pub_default");
      if (!activeProvider) {
        return reply.status(409).send({ errors: [{
          code: "STORAGE_UPLOAD_DESTINATION_UNAVAILABLE",
          message: "This upload has no verifiable storage destination. Start a new upload.",
          requestId: req.id,
        }] });
      }
      if (typeof activeProvider.abortMultipartUpload === "function") {
        await activeProvider
          .abortMultipartUpload({
            key: session.storageKey,
            uploadId: session.multipartUploadId,
          })
          .catch(() => {});
      }
      await repo.updateUploadSessionState(uploadSessionId, "failed");

      return reply.status(200).send({ success: true });
    },
  });
}
