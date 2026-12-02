import {
  bytesEqual,
  clearSensitiveBytes,
  decryptPayload,
  encryptPayload,
  generateAccountMasterKey,
} from "@cantrip/crypto";
import type { AuthMode } from "@cantrip/protocol";
import type {
  AccountEncryptionProfile,
  AccountEncryptionProfileInitializeResult,
  AnonymousRecoveryArtifact,
  EncryptionKeyGrant,
  EncryptionPrincipal,
  EncryptedPayloadEnvelope,
  PasswordKdfParameters,
} from "@cantrip/protocol/encryption";

import { CantripApiError } from "./api-client";
import type {
  AccountEncryptionApi,
  ClientEncryptionAccess,
} from "./account-encryption";
import type {
  ClientDeviceKeyDescriptor,
  ClientDeviceKeyProvider,
} from "./client-device-key-provider";
import {
  ClientEncryptionError,
  type ClientDeviceDescriptor,
  type ClientEncryptionIdentity,
  type ClientEncryptionService,
} from "./client-encryption";
import {
  beginClientEncryptionStartup,
  transitionClientEncryptionStartup,
  type ClientEncryptionStartupBinding,
  type ClientEncryptionStartupEvent,
  type ClientEncryptionStartupState,
} from "./client-encryption-startup";
import {
  installationCatalogSchemaVersion,
  installationDeviceKeyVersion,
  installationKeyAlias,
  type InstallationAccountBinding,
  type InstallationCatalog,
  type InstallationDeviceKey,
  type InstallationMigration,
  type InstallationProfile,
} from "./installation-catalog";

export type DurableClientEncryptionStorage = {
  catalog: InstallationCatalog;
  provider: ClientDeviceKeyProvider;
};

export type PrepareDurableClientEncryptionInput = {
  api: AccountEncryptionApi;
  authMode: AuthMode;
  identity: ClientEncryptionIdentity;
  onStartupState?: (state: ClientEncryptionStartupState) => void;
  password?: string;
  passwordKdf?: PasswordKdfParameters;
  service: ClientEncryptionService;
  storage: DurableClientEncryptionStorage;
};

type WithoutGeneration<Event> = Event extends unknown
  ? Omit<Event, "generation">
  : never;

type StartupDriver = {
  emit(event: WithoutGeneration<ClientEncryptionStartupEvent>): void;
  state(): ClientEncryptionStartupState;
};

type NativeInstallation = {
  device: ClientDeviceKeyDescriptor | null;
  deviceMetadata: InstallationDeviceKey | null;
  keyAlias: string;
  profile: InstallationProfile;
  replacementPending: boolean;
};

type NativeAuthorization = {
  grant: EncryptionKeyGrant;
  principal: EncryptionPrincipal;
};

const bindingPrincipalNamespace = "bbf6dc9d-87b0-5f02-bd56-e9b92e96cbc8";

function startupDriver(
  input: PrepareDurableClientEncryptionInput,
): StartupDriver {
  let current = beginClientEncryptionStartup({
    authMode: input.authMode,
    generation: 1,
    identity: input.identity,
  });
  input.onStartupState?.(current);
  return {
    emit(event) {
      current = transitionClientEncryptionStartup(current, {
        ...event,
        generation: current.generation,
      } as ClientEncryptionStartupEvent);
      input.onStartupState?.(current);
    },
    state: () => current,
  };
}

function publicKeysMatch(
  left: ClientDeviceKeyDescriptor["publicKey"],
  right: ClientDeviceKeyDescriptor["publicKey"],
): boolean {
  return (
    left.version === right.version &&
    left.algorithm === right.algorithm &&
    left.format === right.format &&
    left.value === right.value
  );
}

function apiConflict(error: unknown): boolean {
  return error instanceof CantripApiError && error.status === 409;
}

function activeMasterKeyGrant(
  grants: EncryptionKeyGrant[],
  revision: number,
): EncryptionKeyGrant | null {
  return (
    grants.find(
      (grant) =>
        grant.state === "active" &&
        grant.component === "account-master-key" &&
        grant.keyRevision === revision &&
        grant.wrappedKey.purpose === "client-account-master-key",
    ) ?? null
  );
}

function uuidBytes(value: string): Uint8Array {
  const hex = value.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/u.test(hex)) {
    throw new ClientEncryptionError(
      "identity-mismatch",
      "The installation principal namespace is invalid.",
    );
  }
  return Uint8Array.from(
    hex.match(/.{2}/gu)!.map((part) => Number.parseInt(part, 16)),
  );
}

function formatUuid(bytes: Uint8Array): string {
  const value = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return [
    value.slice(0, 8),
    value.slice(8, 12),
    value.slice(12, 16),
    value.slice(16, 20),
    value.slice(20),
  ].join("-");
}

async function stableBindingPrincipalId(parts: unknown[]): Promise<string> {
  const namespace = uuidBytes(bindingPrincipalNamespace);
  const name = new TextEncoder().encode(JSON.stringify(parts));
  const source = new Uint8Array(namespace.byteLength + name.byteLength);
  source.set(namespace);
  source.set(name, namespace.byteLength);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", source));
  const uuid = digest.slice(0, 16);
  uuid[6] = (uuid[6]! & 0x0f) | 0x50;
  uuid[8] = (uuid[8]! & 0x3f) | 0x80;
  source.fill(0);
  digest.fill(0);
  return formatUuid(uuid);
}

/** Stable UUIDv5 for one installation's initial binding to one server account. */
export function installationBindingPrincipalId(input: {
  identity: ClientEncryptionIdentity;
  installationId: string;
}): Promise<string> {
  return stableBindingPrincipalId([
    "cantrip-installation-binding-v1",
    input.installationId,
    input.identity.serverId,
    input.identity.ownerId,
  ]);
}

/** Stable UUIDv5 for an explicitly recovered replacement installation key. */
function installationReplacementPrincipalId(input: {
  device: ClientDeviceKeyDescriptor;
  identity: ClientEncryptionIdentity;
}): Promise<string> {
  return stableBindingPrincipalId([
    "cantrip-installation-binding-replacement-v1",
    input.device.installationId,
    input.identity.serverId,
    input.identity.ownerId,
    input.device.publicKey.value,
  ]);
}

async function createInstallation(
  catalog: InstallationCatalog,
): Promise<InstallationProfile> {
  const existing = await catalog.getInstallation();
  if (existing) return existing;
  const profile: InstallationProfile = {
    createdAt: new Date().toISOString(),
    installationId: crypto.randomUUID(),
    schemaVersion: installationCatalogSchemaVersion,
  };
  try {
    return await catalog.transaction(async (transaction) => {
      const concurrent = await transaction.getInstallation();
      return concurrent ?? transaction.createInstallation(profile);
    });
  } catch (error) {
    const concurrent = await catalog.getInstallation();
    if (concurrent) return concurrent;
    throw error;
  }
}

async function installationCoordinates(input: {
  identity: ClientEncryptionIdentity;
  profile: InstallationProfile;
}): Promise<{ keyAlias: string; principalId: string }> {
  return {
    keyAlias: installationKeyAlias(input.profile.installationId),
    principalId: await installationBindingPrincipalId({
      identity: input.identity,
      installationId: input.profile.installationId,
    }),
  };
}

async function provisionNativeInstallationAfterAuthorization(input: {
  identity: ClientEncryptionIdentity;
  profile: InstallationProfile | null;
  storage: DurableClientEncryptionStorage;
}): Promise<{
  keyAlias: string;
  native: NativeInstallation;
  principalId: string;
  profile: InstallationProfile;
  replaced: boolean;
}> {
  const existingProfile = input.profile !== null;
  const profile =
    input.profile ?? (await createInstallation(input.storage.catalog));
  const coordinates = await installationCoordinates({
    identity: input.identity,
    profile,
  });
  let native = await locateNativeDevice(input.storage, profile, false);
  let replaced = native.replacementPending;
  if (native.device && native.replacementPending) {
    await catalogReplacementDevice({
      device: native.device,
      storage: input.storage,
    });
  } else if (!native.device && native.deviceMetadata) {
    const device = await replaceMissingInstallationDevice({
      native,
      storage: input.storage,
    });
    native = { ...native, device, replacementPending: true };
    replaced = true;
  } else if (!native.device) {
    if (existingProfile) {
      await markDeviceKeyReplacement({
        catalog: input.storage.catalog,
        keyAlias: native.keyAlias,
        verificationState: "recovery-authorized-before-key-replacement-v1",
      });
    }
    native = await locateNativeDevice(input.storage, profile, true);
    if (native.device && existingProfile) {
      await catalogReplacementDevice({
        device: native.device,
        storage: input.storage,
      });
      native = { ...native, replacementPending: true };
      replaced = true;
    }
  }
  if (!native.device) {
    throw new ClientEncryptionError(
      "device-not-found",
      "The native installation key could not be created.",
    );
  }
  const principalId = replaced
    ? await installationReplacementPrincipalId({
        device: native.device,
        identity: input.identity,
      })
    : coordinates.principalId;
  return { ...coordinates, native, principalId, profile, replaced };
}

function deviceMetadata(
  device: ClientDeviceKeyDescriptor,
): InstallationDeviceKey {
  return {
    createdAt: device.createdAt,
    installationId: device.installationId,
    keyAlias: device.keyAlias,
    provider: device.provider,
    publicKey: { ...device.publicKey },
    status: "active",
    version: installationDeviceKeyVersion,
  };
}

async function locateNativeDevice(
  storage: DurableClientEncryptionStorage,
  profile: InstallationProfile,
  allowCreate: boolean,
): Promise<NativeInstallation> {
  const keyAlias = installationKeyAlias(profile.installationId);
  const metadata = await storage.catalog.getDeviceKey(keyAlias);
  // The catalog is authoritative for whether this installation owns a native
  // key. Querying a platform provider without metadata can trigger an OS
  // credential prompt for a stale alias and cannot recover a valid binding.
  let device = metadata ? await storage.provider.inspect(keyAlias) : null;
  if (metadata && !device) {
    return {
      device: null,
      deviceMetadata: metadata,
      keyAlias,
      profile,
      replacementPending: false,
    };
  }
  if (!device && allowCreate) {
    device = await storage.provider.create({
      installationId: profile.installationId,
      keyAlias,
    });
  }
  if (!device) {
    return {
      device: null,
      deviceMetadata: metadata,
      keyAlias,
      profile,
      replacementPending: false,
    };
  }
  const structuralMismatch =
    device.installationId !== profile.installationId ||
    device.keyAlias !== keyAlias ||
    device.provider !== storage.provider.backend ||
    (metadata &&
      (metadata.installationId !== device.installationId ||
        metadata.provider !== device.provider ||
        metadata.status !== "active" ||
        metadata.version !== installationDeviceKeyVersion));
  if (structuralMismatch) {
    throw new ClientEncryptionError(
      "identity-mismatch",
      "The native installation key conflicts with its catalog metadata.",
    );
  }
  const descriptorMismatch =
    metadata &&
    (metadata.createdAt !== device.createdAt ||
      !publicKeysMatch(metadata.publicKey, device.publicKey));
  const replacementPending =
    (
      await storage.catalog.getMigration(
        deviceKeyReplacementMigrationId(keyAlias),
      )
    )?.state === "in-progress";
  if (descriptorMismatch && !replacementPending) {
    throw new ClientEncryptionError(
      "identity-mismatch",
      "The native installation key conflicts with its catalog metadata.",
    );
  }
  const stored = metadata ?? deviceMetadata(device);
  if (!metadata) {
    await storage.catalog.transaction((transaction) =>
      transaction.putDeviceKey(stored),
    );
  }
  return {
    device,
    deviceMetadata: stored,
    keyAlias,
    profile,
    replacementPending,
  };
}

function deviceKeyReplacementMigrationId(keyAlias: string): string {
  return `device-key-replacement-v1:${keyAlias}`;
}

async function markDeviceKeyReplacement(input: {
  catalog: InstallationCatalog;
  keyAlias: string;
  verificationState: string;
}): Promise<InstallationMigration> {
  const migrationId = deviceKeyReplacementMigrationId(input.keyAlias);
  return input.catalog.transaction(async (transaction) => {
    const existing = await transaction.getMigration(migrationId);
    const migration: InstallationMigration = {
      completedAt: null,
      migrationId,
      startedAt: existing?.startedAt ?? new Date().toISOString(),
      state: "in-progress",
      verificationState: input.verificationState,
    };
    await transaction.putMigration(migration);
    return migration;
  });
}

async function catalogReplacementDevice(input: {
  device: ClientDeviceKeyDescriptor;
  storage: DurableClientEncryptionStorage;
}): Promise<void> {
  const migration = await markDeviceKeyReplacement({
    catalog: input.storage.catalog,
    keyAlias: input.device.keyAlias,
    verificationState: "recovery-authorized-before-catalog-update-v1",
  });
  await input.storage.catalog.transaction(async (transaction) => {
    await transaction.replaceDeviceKey(deviceMetadata(input.device));
    await transaction.putMigration({
      ...migration,
      verificationState: "replacement-key-cataloged-awaiting-grant-v1",
    });
  });
}

async function completedDeviceKeyReplacement(input: {
  catalog: InstallationCatalog;
  keyAlias: string;
}): Promise<InstallationMigration> {
  const migrationId = deviceKeyReplacementMigrationId(input.keyAlias);
  const existing = await input.catalog.getMigration(migrationId);
  if (!existing || existing.state !== "in-progress") {
    throw new ClientEncryptionError(
      "identity-mismatch",
      "The installation key replacement checkpoint is missing.",
    );
  }
  return {
    ...existing,
    completedAt: new Date().toISOString(),
    state: "verified",
    verificationState: "replacement-grant-unwrapped-and-verified-v1",
  };
}

async function replaceMissingInstallationDevice(input: {
  native: NativeInstallation;
  storage: DurableClientEncryptionStorage;
}): Promise<ClientDeviceKeyDescriptor> {
  if (!input.native.deviceMetadata) {
    throw new ClientEncryptionError(
      "device-not-found",
      "No cataloged installation key is available to recover.",
    );
  }
  await markDeviceKeyReplacement({
    catalog: input.storage.catalog,
    keyAlias: input.native.keyAlias,
    verificationState: "recovery-authorized-before-key-replacement-v1",
  });
  const device = await input.storage.provider.replaceMissing({
    installationId: input.native.profile.installationId,
    keyAlias: input.native.keyAlias,
  });
  if (
    device.installationId !== input.native.profile.installationId ||
    device.keyAlias !== input.native.keyAlias ||
    device.provider !== input.storage.provider.backend
  ) {
    throw new ClientEncryptionError(
      "identity-mismatch",
      "The replacement installation key conflicts with the stable installation profile.",
    );
  }
  await catalogReplacementDevice({ device, storage: input.storage });
  return device;
}

async function reconcilePrincipal(input: {
  api: AccountEncryptionApi;
  device: ClientDeviceKeyDescriptor;
  principalId: string;
  principals?: EncryptionPrincipal[];
}): Promise<EncryptionPrincipal> {
  let principal = (input.principals ?? (await input.api.listPrincipals())).find(
    (candidate) => candidate.id === input.principalId,
  );
  if (!principal) {
    try {
      principal = await input.api.createPrincipal({
        id: input.principalId,
        kind: "client",
        label: "Cantrip installation",
        publicKey: input.device.publicKey,
      });
    } catch (error) {
      if (!apiConflict(error)) throw error;
      principal = (await input.api.listPrincipals()).find(
        (candidate) => candidate.id === input.principalId,
      );
    }
  }
  if (
    !principal ||
    principal.kind !== "client" ||
    !publicKeysMatch(principal.publicKey, input.device.publicKey)
  ) {
    throw new ClientEncryptionError(
      "identity-mismatch",
      "This installation binding conflicts with another encryption key.",
    );
  }
  if (principal.state === "pending") {
    try {
      principal = await input.api.approvePrincipal(
        principal.id,
        principal.revision,
      );
    } catch (error) {
      if (!apiConflict(error)) throw error;
      principal = (await input.api.listPrincipals()).find(
        (candidate) => candidate.id === input.principalId,
      );
    }
  }
  if (!principal || principal.state !== "approved") {
    throw new ClientEncryptionError(
      "principal-unavailable",
      "This installation binding is not approved for encryption.",
    );
  }
  return principal;
}

async function provisionNativeAuthorization(input: {
  api: AccountEncryptionApi;
  device: ClientDeviceKeyDescriptor;
  identity: ClientEncryptionIdentity;
  principalId: string;
  principals?: EncryptionPrincipal[];
  service: ClientEncryptionService;
}): Promise<NativeAuthorization> {
  const principal = await reconcilePrincipal(input);
  const revision = input.service.getSnapshot().masterKeyRevision;
  if (!revision) {
    throw new ClientEncryptionError(
      "locked",
      "Encryption must be unlocked before provisioning an installation binding.",
    );
  }
  let grant = activeMasterKeyGrant(
    await input.api.listGrants(principal.id),
    revision,
  );
  if (!grant) {
    const wrappedKey = await input.service.createDeviceWrapperFor({
      clientId: principal.id,
      identity: input.identity,
      publicKey: input.device.publicKey,
    });
    try {
      grant = await input.api.createGrant(principal.id, {
        component: "account-master-key",
        keyRevision: revision,
        wrappedKey,
      });
    } catch (error) {
      if (!apiConflict(error)) throw error;
      grant = activeMasterKeyGrant(
        await input.api.listGrants(principal.id),
        revision,
      );
    }
  }
  if (!grant) {
    throw new ClientEncryptionError(
      "principal-unavailable",
      "The installation's Account Master Key grant is unavailable.",
    );
  }
  return { grant, principal };
}

function startupBinding(input: {
  grant: EncryptionKeyGrant;
  keyAlias: string;
  principal: EncryptionPrincipal;
}): ClientEncryptionStartupBinding {
  return {
    grantRevision: input.grant.revision,
    keyAlias: input.keyAlias,
    masterKeyRevision: input.grant.keyRevision,
    principalId: input.principal.id,
  };
}

function bindingRecord(input: {
  authorization: NativeAuthorization;
  identity: ClientEncryptionIdentity;
  keyAlias: string;
}): InstallationAccountBinding {
  return {
    ...startupBinding({
      ...input.authorization,
      keyAlias: input.keyAlias,
    }),
    ownerId: input.identity.ownerId,
    serverId: input.identity.serverId,
    updatedAt: new Date().toISOString(),
  };
}

function startupBindingFromRecord(
  binding: InstallationAccountBinding,
): ClientEncryptionStartupBinding {
  return {
    grantRevision: binding.grantRevision,
    keyAlias: binding.keyAlias,
    masterKeyRevision: binding.masterKeyRevision,
    principalId: binding.principalId,
  };
}

function bindingIdentityMatches(
  existing: InstallationAccountBinding,
  candidate: InstallationAccountBinding,
): boolean {
  return (
    existing.serverId === candidate.serverId &&
    existing.ownerId === candidate.ownerId &&
    existing.principalId === candidate.principalId &&
    existing.keyAlias === candidate.keyAlias
  );
}

async function commitBinding(
  catalog: InstallationCatalog,
  binding: InstallationAccountBinding,
  migration?: InstallationMigration,
  allowVerifiedPrincipalReplacement = false,
): Promise<void> {
  await catalog.transaction(async (transaction) => {
    const existing = await transaction.getAccountBinding(
      binding.serverId,
      binding.ownerId,
    );
    if (
      existing &&
      !bindingIdentityMatches(existing, binding) &&
      !(
        allowVerifiedPrincipalReplacement &&
        existing.serverId === binding.serverId &&
        existing.ownerId === binding.ownerId &&
        existing.keyAlias === binding.keyAlias
      )
    ) {
      throw new ClientEncryptionError(
        "identity-mismatch",
        "The installation catalog contains a conflicting account binding.",
      );
    }
    if (
      existing &&
      (binding.masterKeyRevision < existing.masterKeyRevision ||
        (binding.masterKeyRevision === existing.masterKeyRevision &&
          binding.grantRevision < existing.grantRevision))
    ) {
      throw new ClientEncryptionError(
        "identity-mismatch",
        "The installation catalog rejected a stale account binding.",
      );
    }
    await transaction.putAccountBinding(binding);
    if (migration) await transaction.putMigration(migration);
  });
}

async function findNativeAuthorization(input: {
  api: AccountEncryptionApi;
  binding: InstallationAccountBinding;
  device: ClientDeviceKeyDescriptor;
  masterKeyRevision: number;
}): Promise<NativeAuthorization | null> {
  if (
    input.binding.keyAlias !== input.device.keyAlias ||
    input.binding.masterKeyRevision !== input.masterKeyRevision
  ) {
    return null;
  }
  const principal = (await input.api.listPrincipals()).find(
    (candidate) => candidate.id === input.binding.principalId,
  );
  if (!principal || principal.state !== "approved") return null;
  if (!publicKeysMatch(principal.publicKey, input.device.publicKey)) {
    return null;
  }
  const grant = activeMasterKeyGrant(
    await input.api.listGrants(principal.id),
    input.masterKeyRevision,
  );
  return grant ? { grant, principal } : null;
}

async function legacyDeviceStatus(
  service: ClientEncryptionService,
  identity: ClientEncryptionIdentity,
): Promise<
  | { device: ClientDeviceDescriptor; status: "available" }
  | { status: "corrupt" | "missing" | "unsupported" }
> {
  try {
    const device = await service.loadLegacyDevice(identity);
    return device ? { device, status: "available" } : { status: "missing" };
  } catch (error) {
    if (error instanceof ClientEncryptionError) {
      if (error.code === "unsupported-version")
        return { status: "unsupported" };
      if (error.code === "corrupt-device-record") return { status: "corrupt" };
    }
    throw error;
  }
}

async function unlockLegacy(input: {
  api: AccountEncryptionApi;
  device: ClientDeviceDescriptor;
  identity: ClientEncryptionIdentity;
  profile: AccountEncryptionProfile;
  service: ClientEncryptionService;
}): Promise<boolean> {
  const principal = (await input.api.listPrincipals()).find(
    (candidate) => candidate.id === input.device.clientId,
  );
  if (
    !principal ||
    principal.state !== "approved" ||
    !publicKeysMatch(principal.publicKey, input.device.publicKey)
  ) {
    return false;
  }
  const grant = activeMasterKeyGrant(
    await input.api.listGrants(principal.id),
    input.profile.activeMasterKeyRevision,
  );
  if (!grant) return false;
  await input.service.unlockWithLegacyDevice({
    grant,
    identity: input.identity,
    principal,
  });
  return true;
}

function migrationId(principalId: string): string {
  return `legacy-indexeddb-v1:${principalId}`;
}

const migrationMarkerPlaintext = new TextEncoder().encode(
  "cantrip-native-migration-verification-v1",
);

function migrationMarkerAssociatedData(input: {
  identity: ClientEncryptionIdentity;
  migrationId: string;
  revision: number;
}) {
  return {
    component: "client-control-content" as const,
    field: "verification_marker",
    formatVersion: 1 as const,
    keyRevision: input.revision,
    ownerId: input.identity.ownerId,
    rowId: input.migrationId,
    table: "installation_migration",
  };
}

async function createMigrationMarker(input: {
  identity: ClientEncryptionIdentity;
  migrationId: string;
  service: ClientEncryptionService;
}): Promise<EncryptedPayloadEnvelope> {
  const revision = input.service.getSnapshot().masterKeyRevision;
  if (!revision) {
    throw new ClientEncryptionError(
      "locked",
      "The legacy Account Master Key is unavailable for migration verification.",
    );
  }
  const key = input.service.componentKey({
    component: "client-control-content",
    identity: input.identity,
    keyRevision: revision,
  });
  try {
    return await encryptPayload({
      associatedData: migrationMarkerAssociatedData({
        identity: input.identity,
        migrationId: input.migrationId,
        revision,
      }),
      key,
      plaintext: migrationMarkerPlaintext,
    });
  } finally {
    clearSensitiveBytes(key);
  }
}

async function verifyMigrationMarker(input: {
  envelope: EncryptedPayloadEnvelope;
  identity: ClientEncryptionIdentity;
  migrationId: string;
  service: ClientEncryptionService;
}): Promise<void> {
  const revision = input.service.getSnapshot().masterKeyRevision;
  if (!revision) {
    throw new ClientEncryptionError(
      "locked",
      "The native Account Master Key is unavailable for migration verification.",
    );
  }
  const key = input.service.componentKey({
    component: "client-control-content",
    identity: input.identity,
    keyRevision: revision,
  });
  let opened: Uint8Array | null = null;
  try {
    opened = await decryptPayload({
      associatedData: migrationMarkerAssociatedData({
        identity: input.identity,
        migrationId: input.migrationId,
        revision,
      }),
      envelope: input.envelope,
      key,
    });
    if (!bytesEqual(opened, migrationMarkerPlaintext)) {
      throw new ClientEncryptionError(
        "decryption-failed",
        "The native installation key failed migration marker verification.",
      );
    }
  } finally {
    clearSensitiveBytes(key);
    if (opened) clearSensitiveBytes(opened);
  }
}

async function markMigrationStarted(input: {
  catalog: InstallationCatalog;
  migrationId: string;
}): Promise<InstallationMigration> {
  return input.catalog.transaction(async (transaction) => {
    const existing = await transaction.getMigration(input.migrationId);
    if (existing?.state === "verified") return existing;
    const migration: InstallationMigration = {
      completedAt: null,
      migrationId: input.migrationId,
      startedAt: existing?.startedAt ?? new Date().toISOString(),
      state: "in-progress",
      verificationState: "legacy-account-master-key-unlocked-v1",
    };
    await transaction.putMigration(migration);
    return migration;
  });
}

async function migrateLegacyDevice(input: {
  allowBindingReplacement?: boolean;
  api: AccountEncryptionApi;
  device: ClientDeviceKeyDescriptor;
  identity: ClientEncryptionIdentity;
  keyAlias: string;
  principalId: string;
  service: ClientEncryptionService;
  storage: DurableClientEncryptionStorage;
}): Promise<{
  binding: InstallationAccountBinding;
  migration: InstallationMigration;
}> {
  const id = migrationId(input.principalId);
  const started = await markMigrationStarted({
    catalog: input.storage.catalog,
    migrationId: id,
  });
  const verificationMarker = await createMigrationMarker({
    identity: input.identity,
    migrationId: id,
    service: input.service,
  });
  const authorization = await provisionNativeAuthorization(input);
  await input.service.unlockWithKeyProvider({
    device: input.device,
    grant: authorization.grant,
    identity: input.identity,
    principal: authorization.principal,
    provider: input.storage.provider,
    verifyCurrentMasterKey: true,
  });
  await verifyMigrationMarker({
    envelope: verificationMarker,
    identity: input.identity,
    migrationId: id,
    service: input.service,
  });
  const binding = bindingRecord({
    authorization,
    identity: input.identity,
    keyAlias: input.keyAlias,
  });
  const migration: InstallationMigration = {
    ...started,
    completedAt: new Date().toISOString(),
    state: "verified",
    verificationState: "native-grant-unwrapped-and-marker-decrypted-v1",
  };
  await commitBinding(
    input.storage.catalog,
    binding,
    migration,
    Boolean(input.allowBindingReplacement),
  );
  return { binding, migration };
}

async function authorizeAccountRecovery(input: {
  api: AccountEncryptionApi;
  identity: ClientEncryptionIdentity;
  password: string;
  profile: AccountEncryptionProfile;
  reauthenticate?: boolean;
  service: ClientEncryptionService;
}): Promise<void> {
  if (!input.profile.passwordWrappedMasterKey) {
    throw new ClientEncryptionError(
      "locked",
      "This account does not have password recovery configured.",
    );
  }
  if (input.reauthenticate !== false) {
    await input.api.reauthenticate(input.password);
  }
  await input.service.unlockWithPassword({
    identity: input.identity,
    password: input.password,
    wrapper: input.profile.passwordWrappedMasterKey,
  });
}

async function completeAccountRecovery(input: {
  api: AccountEncryptionApi;
  device: ClientDeviceKeyDescriptor;
  identity: ClientEncryptionIdentity;
  keyAlias: string;
  principalId: string;
  replaced: boolean;
  service: ClientEncryptionService;
  storage: DurableClientEncryptionStorage;
}): Promise<InstallationAccountBinding> {
  const principalId = input.replaced
    ? await installationReplacementPrincipalId({
        device: input.device,
        identity: input.identity,
      })
    : input.principalId;
  const authorization = await provisionNativeAuthorization({
    ...input,
    device: input.device,
    principalId,
  });
  await input.service.unlockWithKeyProvider({
    device: input.device,
    grant: authorization.grant,
    identity: input.identity,
    principal: authorization.principal,
    provider: input.storage.provider,
    verifyCurrentMasterKey: true,
  });
  const binding = bindingRecord({
    authorization,
    identity: input.identity,
    keyAlias: input.keyAlias,
  });
  await commitBinding(
    input.storage.catalog,
    binding,
    input.replaced
      ? await completedDeviceKeyReplacement({
          catalog: input.storage.catalog,
          keyAlias: input.device.keyAlias,
        })
      : undefined,
    input.replaced,
  );
  return binding;
}

async function recoverAccount(input: {
  api: AccountEncryptionApi;
  credentialAlreadyVerified?: boolean;
  device: ClientDeviceKeyDescriptor | null;
  identity: ClientEncryptionIdentity;
  keyAlias: string;
  native?: NativeInstallation;
  password: string;
  principalId: string;
  profile: AccountEncryptionProfile;
  service: ClientEncryptionService;
  storage: DurableClientEncryptionStorage;
}): Promise<InstallationAccountBinding> {
  await authorizeAccountRecovery({
    ...input,
    reauthenticate: !input.credentialAlreadyVerified,
  });
  let device = input.device;
  let replaced = Boolean(input.native?.replacementPending);
  if (!device && input.native?.deviceMetadata) {
    device = await replaceMissingInstallationDevice({
      native: input.native,
      storage: input.storage,
    });
    replaced = true;
  } else if (!device && input.native) {
    const provisioned = await locateNativeDevice(
      input.storage,
      input.native.profile,
      true,
    );
    device = provisioned.device;
  }
  if (!device) {
    throw new ClientEncryptionError(
      "device-not-found",
      "The installation key could not be recovered.",
    );
  }
  if (input.native?.replacementPending) {
    await catalogReplacementDevice({ device, storage: input.storage });
  }
  return completeAccountRecovery({ ...input, device, replaced });
}

async function initializeNativeProfile(input: {
  api: AccountEncryptionApi;
  authMode: AuthMode;
  credentialAlreadyVerified?: boolean;
  device: ClientDeviceKeyDescriptor;
  identity: ClientEncryptionIdentity;
  keyAlias: string;
  password?: string;
  passwordKdf?: PasswordKdfParameters;
  principalId: string;
  service: ClientEncryptionService;
  storage: DurableClientEncryptionStorage;
}): Promise<{
  binding: InstallationAccountBinding | null;
  result: AccountEncryptionProfileInitializeResult;
}> {
  const accountPassword =
    input.authMode === "none" ? undefined : input.password;
  if (input.authMode !== "none" && !accountPassword) {
    throw new ClientEncryptionError(
      "locked",
      "Normal sign-in is required to initialize private data encryption.",
    );
  }
  if (accountPassword && !input.credentialAlreadyVerified) {
    await input.api.reauthenticate(accountPassword);
  }
  const accountMasterKey = generateAccountMasterKey();
  try {
    input.service.setAccountMasterKey({
      accountMasterKey,
      identity: input.identity,
      masterKeyRevision: 1,
    });
    const passwordWrappedMasterKey = accountPassword
      ? await input.service.createPasswordWrapper({
          identity: input.identity,
          password: accountPassword,
          kdf: input.passwordKdf,
        })
      : null;
    const result = await input.api.initializeProfile({
      profile: {
        activeMasterKeyRevision: 1,
        formatVersion: 1,
        passwordKdf: passwordWrappedMasterKey?.kdf ?? null,
        passwordWrappedMasterKey,
        payloadMigrationStatus: "complete",
      },
      initialClient: {
        id: input.principalId,
        label: "Cantrip installation",
        publicKey: input.device.publicKey,
        wrappedMasterKey: await input.service.createDeviceWrapperFor({
          clientId: input.principalId,
          identity: input.identity,
          publicKey: input.device.publicKey,
        }),
      },
    });
    if (!result.created) {
      input.service.lock();
      if (input.authMode === "none") {
        const authorization = await findNativeAuthorization({
          api: input.api,
          binding: {
            grantRevision: 1,
            keyAlias: input.keyAlias,
            masterKeyRevision: result.profile.activeMasterKeyRevision,
            ownerId: input.identity.ownerId,
            principalId: input.principalId,
            serverId: input.identity.serverId,
            updatedAt: new Date().toISOString(),
          },
          device: input.device,
          masterKeyRevision: result.profile.activeMasterKeyRevision,
        });
        if (!authorization) return { binding: null, result };
        await input.service.unlockWithKeyProvider({
          device: input.device,
          grant: authorization.grant,
          identity: input.identity,
          principal: authorization.principal,
          provider: input.storage.provider,
        });
        const binding = bindingRecord({
          authorization,
          identity: input.identity,
          keyAlias: input.keyAlias,
        });
        await commitBinding(input.storage.catalog, binding);
        return { binding, result };
      }
      const binding = await recoverAccount({
        ...input,
        credentialAlreadyVerified: Boolean(input.credentialAlreadyVerified),
        password: accountPassword!,
        profile: result.profile,
      });
      return { binding, result };
    }
    await input.service.unlockWithKeyProvider({
      device: input.device,
      grant: result.grant,
      identity: input.identity,
      principal: result.principal,
      provider: input.storage.provider,
      verifyCurrentMasterKey: true,
    });
    const binding = bindingRecord({
      authorization: { grant: result.grant, principal: result.principal },
      identity: input.identity,
      keyAlias: input.keyAlias,
    });
    await commitBinding(input.storage.catalog, binding);
    return { binding, result };
  } finally {
    clearSensitiveBytes(accountMasterKey);
  }
}

function recoveryAccess(
  reason:
    | "anonymous-binding-missing"
    | "anonymous-device-missing"
    | "legacy-device-corrupt"
    | "legacy-device-unsupported",
): ClientEncryptionAccess {
  const messages = {
    "anonymous-binding-missing":
      "This anonymous profile is not authorized for the native installation key. Import its recovery artifact to continue.",
    "anonymous-device-missing":
      "This anonymous profile's device key is missing. Import its recovery artifact to continue; without it the encrypted data is unrecoverable.",
    "legacy-device-corrupt":
      "The legacy device registration is corrupt. Import the anonymous recovery artifact to continue.",
    "legacy-device-unsupported":
      "The legacy device registration requires a compatible Cantrip version before it can be migrated.",
  } as const;
  return { message: messages[reason], reason, status: "recovery-required" };
}

function anonymousRecoveryId(principalId: string): string {
  return `anonymous-recovery-v1:${principalId}`;
}

async function prepareAnonymousRecoveryArtifact(input: {
  authMode: AuthMode;
  catalog: InstallationCatalog;
  custodyBackend: ClientDeviceKeyProvider["backend"];
  identity: ClientEncryptionIdentity;
  principalId: string;
  service: ClientEncryptionService;
}): Promise<ClientEncryptionAccess> {
  if (input.authMode !== "none") return { status: "ready" };
  const confirmationId = anonymousRecoveryId(input.principalId);
  const existing = await input.catalog.getMigration(confirmationId);
  if (existing?.state === "verified") return { status: "ready" };
  if (input.custodyBackend === "development-file-vault") {
    await input.catalog.transaction(async (transaction) => {
      const current = await transaction.getMigration(confirmationId);
      if (current?.state === "verified") return;
      const now = new Date().toISOString();
      await transaction.putMigration({
        completedAt: now,
        migrationId: confirmationId,
        startedAt: current?.startedAt ?? now,
        state: "verified",
        verificationState: "development-file-vault-custody-v1",
      });
    });
    return { status: "ready" };
  }
  if (!existing) {
    await input.catalog.transaction(async (transaction) => {
      const concurrent = await transaction.getMigration(confirmationId);
      if (concurrent) return;
      await transaction.putMigration({
        completedAt: null,
        migrationId: confirmationId,
        startedAt: new Date().toISOString(),
        state: "pending",
        verificationState: "recovery-artifact-save-required-v1",
      });
    });
  }
  return {
    artifact: await input.service.createAnonymousRecoveryArtifact(
      input.identity,
    ),
    confirmationId,
    status: "recovery-artifact-required",
  };
}

export async function confirmDurableAnonymousRecoveryArtifact(input: {
  catalog: InstallationCatalog;
  confirmationId: string;
}): Promise<void> {
  if (!input.confirmationId.startsWith("anonymous-recovery-v1:")) {
    throw new ClientEncryptionError(
      "recovery-artifact-invalid",
      "The anonymous recovery confirmation is invalid.",
    );
  }
  await input.catalog.transaction(async (transaction) => {
    const recovery = await transaction.getMigration(input.confirmationId);
    if (!recovery) {
      throw new ClientEncryptionError(
        "recovery-artifact-invalid",
        "The anonymous recovery setup is not pending.",
      );
    }
    if (recovery.state === "verified") return;
    await transaction.putMigration({
      ...recovery,
      completedAt: new Date().toISOString(),
      state: "verified",
      verificationState: "recovery-artifact-save-confirmed-v1",
    });
  });
}

export async function recoverDurableAnonymousClientEncryption(input: {
  api: AccountEncryptionApi;
  artifact: AnonymousRecoveryArtifact;
  identity: ClientEncryptionIdentity;
  service: ClientEncryptionService;
  storage: DurableClientEncryptionStorage;
}): Promise<void> {
  if (
    input.artifact.serverId !== input.identity.serverId ||
    input.artifact.ownerId !== input.identity.ownerId
  ) {
    throw new ClientEncryptionError(
      "identity-mismatch",
      "The anonymous recovery file belongs to another server or account.",
    );
  }
  const serverProfile = await input.api.getProfile();
  if (serverProfile.status !== "initialized") {
    throw new ClientEncryptionError(
      "recovery-artifact-invalid",
      "The server does not have an anonymous encryption profile to recover.",
    );
  }
  if (serverProfile.profile.passwordWrappedMasterKey) {
    throw new ClientEncryptionError(
      "recovery-artifact-invalid",
      "Account profiles must use password-based device recovery.",
    );
  }
  if (
    input.artifact.masterKeyRevision !==
    serverProfile.profile.activeMasterKeyRevision
  ) {
    throw new ClientEncryptionError(
      "recovery-artifact-invalid",
      "The anonymous recovery file targets another encryption revision.",
    );
  }

  await input.service.unlockWithAnonymousRecoveryArtifact({
    artifact: input.artifact,
    identity: input.identity,
  });
  const provisioned = await provisionNativeInstallationAfterAuthorization({
    identity: input.identity,
    profile: await input.storage.catalog.getInstallation(),
    storage: input.storage,
  });
  const { native, principalId, profile, replaced } = provisioned;
  const device = native.device!;
  const authorization = await provisionNativeAuthorization({
    ...input,
    device,
    principalId,
  });
  await input.service.unlockWithKeyProvider({
    device,
    grant: authorization.grant,
    identity: input.identity,
    principal: authorization.principal,
    provider: input.storage.provider,
    verifyCurrentMasterKey: true,
  });
  await commitBinding(
    input.storage.catalog,
    bindingRecord({
      authorization,
      identity: input.identity,
      keyAlias: native.keyAlias,
    }),
    replaced
      ? await completedDeviceKeyReplacement({
          catalog: input.storage.catalog,
          keyAlias: device.keyAlias,
        })
      : {
          completedAt: new Date().toISOString(),
          migrationId: anonymousRecoveryId(principalId),
          startedAt: new Date().toISOString(),
          state: "verified",
          verificationState: "recovery-artifact-imported-and-grant-verified-v1",
        },
    replaced,
  );
  if (replaced) {
    await input.storage.catalog.transaction((transaction) =>
      transaction.putMigration({
        completedAt: new Date().toISOString(),
        migrationId: anonymousRecoveryId(principalId),
        startedAt: new Date().toISOString(),
        state: "verified",
        verificationState: "recovery-artifact-imported-and-grant-verified-v1",
      }),
    );
  }
}

export async function prepareDurableClientEncryption(
  input: PrepareDurableClientEncryptionInput,
): Promise<ClientEncryptionAccess> {
  const startup = startupDriver(input);
  try {
    let profile = await input.storage.catalog.getInstallation();
    let coordinates = profile
      ? await installationCoordinates({ identity: input.identity, profile })
      : null;
    if (profile && coordinates) {
      startup.emit({
        installationId: profile.installationId,
        keyAlias: coordinates.keyAlias,
        type: "installation-ready",
      });
    } else {
      startup.emit({ type: "installation-missing" });
    }
    const serverProfile = await input.api.getProfile();
    if (serverProfile.status === "uninitialized") {
      startup.emit({ status: "uninitialized", type: "profile-loaded" });
      startup.emit({
        credentialAvailable:
          input.authMode === "none" || Boolean(input.password),
        type: "initialization-requested",
      });
      if (startup.state().phase === "credential-required") {
        return {
          credential: "password",
          reason: "initialize",
          status: "credential-required",
        };
      }
      const credentialAlreadyVerified = input.authMode !== "none";
      if (credentialAlreadyVerified) {
        await input.api.reauthenticate(input.password!);
      }
      const provisioned = await provisionNativeInstallationAfterAuthorization({
        identity: input.identity,
        profile,
        storage: input.storage,
      });
      profile = provisioned.profile;
      coordinates = provisioned;
      if (startup.state().installationId === null) {
        startup.emit({
          installationId: profile.installationId,
          keyAlias: coordinates.keyAlias,
          type: "installation-ready",
        });
      }
      const initialized = await initializeNativeProfile({
        ...input,
        credentialAlreadyVerified,
        device: provisioned.native.device!,
        keyAlias: coordinates.keyAlias,
        principalId: provisioned.principalId,
      });
      if (!initialized.binding) {
        startup.emit({
          masterKeyRevision: initialized.result.profile.activeMasterKeyRevision,
          type: "profile-initialized-elsewhere",
        });
        return recoveryAccess("anonymous-binding-missing");
      }
      if (provisioned.replaced) {
        const completedReplacement = await completedDeviceKeyReplacement({
          catalog: input.storage.catalog,
          keyAlias: provisioned.keyAlias,
        });
        await input.storage.catalog.transaction((transaction) =>
          transaction.putMigration(completedReplacement),
        );
      }
      startup.emit({
        binding: startupBindingFromRecord(initialized.binding),
        installationId: profile.installationId,
        type: "profile-initialized",
      });
      return prepareAnonymousRecoveryArtifact({
        authMode: input.authMode,
        catalog: input.storage.catalog,
        custodyBackend: input.storage.provider.backend,
        identity: input.identity,
        principalId: provisioned.principalId,
        service: input.service,
      });
    }

    const activeRevision = serverProfile.profile.activeMasterKeyRevision;
    startup.emit({
      masterKeyRevision: activeRevision,
      status: "initialized",
      type: "profile-loaded",
    });
    let native = profile
      ? await locateNativeDevice(input.storage, profile, false)
      : null;
    startup.emit(
      native?.device
        ? {
            keyAlias: coordinates!.keyAlias,
            status: "available",
            type: "device-key-loaded",
          }
        : { status: "missing", type: "device-key-loaded" },
    );

    const localBinding = profile
      ? await input.storage.catalog.getAccountBinding(
          input.identity.serverId,
          input.identity.ownerId,
        )
      : null;
    // Repair only the narrow crash window where the server committed the
    // deterministic principal and grant before the catalog committed binding.
    // findNativeAuthorization still requires an exact key and active grant.
    const resumableBinding =
      native?.device && coordinates
        ? {
            grantRevision: 1,
            keyAlias: coordinates.keyAlias,
            masterKeyRevision: activeRevision,
            ownerId: input.identity.ownerId,
            principalId: native.replacementPending
              ? await installationReplacementPrincipalId({
                  device: native.device,
                  identity: input.identity,
                })
              : coordinates.principalId,
            serverId: input.identity.serverId,
            updatedAt: new Date().toISOString(),
          }
        : null;
    const authorizationBinding = native?.replacementPending
      ? resumableBinding
      : (localBinding ?? resumableBinding);
    const nativeAuthorization =
      native?.device && authorizationBinding
        ? await findNativeAuthorization({
            api: input.api,
            binding: authorizationBinding,
            device: native.device,
            masterKeyRevision: activeRevision,
          })
        : null;
    if (native?.device && authorizationBinding && nativeAuthorization) {
      const currentBinding = startupBinding({
        ...nativeAuthorization,
        keyAlias: coordinates!.keyAlias,
      });
      startup.emit({
        binding: currentBinding,
        status: "available",
        type: "binding-loaded",
      });
      await input.service.unlockWithKeyProvider({
        device: native.device,
        grant: nativeAuthorization.grant,
        identity: input.identity,
        principal: nativeAuthorization.principal,
        provider: input.storage.provider,
      });
      await commitBinding(
        input.storage.catalog,
        bindingRecord({
          authorization: nativeAuthorization,
          identity: input.identity,
          keyAlias: coordinates!.keyAlias,
        }),
        native.replacementPending
          ? await completedDeviceKeyReplacement({
              catalog: input.storage.catalog,
              keyAlias: native.keyAlias,
            })
          : undefined,
        native.replacementPending,
      );
      startup.emit({
        binding: currentBinding,
        installationId: native.profile.installationId,
        type: "device-unlocked",
      });
      return prepareAnonymousRecoveryArtifact({
        authMode: input.authMode,
        catalog: input.storage.catalog,
        custodyBackend: input.storage.provider.backend,
        identity: input.identity,
        principalId: currentBinding.principalId,
        service: input.service,
      });
    }
    if (native?.device) {
      startup.emit({ status: "missing", type: "binding-loaded" });
    }

    const legacy = await legacyDeviceStatus(input.service, input.identity);
    let legacyUnlocked = false;
    if (legacy.status === "available") {
      legacyUnlocked = await unlockLegacy({
        api: input.api,
        device: legacy.device,
        identity: input.identity,
        profile: serverProfile.profile,
        service: input.service,
      });
    }
    startup.emit({
      status:
        legacy.status === "available"
          ? legacyUnlocked
            ? "available"
            : "missing"
          : legacy.status,
      type: "legacy-device-loaded",
    });
    if (legacyUnlocked) {
      const provisioned = await provisionNativeInstallationAfterAuthorization({
        identity: input.identity,
        profile,
        storage: input.storage,
      });
      profile = provisioned.profile;
      coordinates = provisioned;
      native = provisioned.native;
      if (startup.state().installationId === null) {
        startup.emit({
          installationId: native.profile.installationId,
          keyAlias: coordinates.keyAlias,
          type: "installation-ready",
        });
      }
      const migrated = await migrateLegacyDevice({
        ...input,
        allowBindingReplacement: provisioned.replaced,
        device: native.device!,
        keyAlias: coordinates.keyAlias,
        principalId: provisioned.principalId,
      });
      if (provisioned.replaced) {
        const completedReplacement = await completedDeviceKeyReplacement({
          catalog: input.storage.catalog,
          keyAlias: coordinates.keyAlias,
        });
        await input.storage.catalog.transaction((transaction) =>
          transaction.putMigration(completedReplacement),
        );
      }
      startup.emit({
        binding: startupBindingFromRecord(migrated.binding),
        installationId: native.profile.installationId,
        type: "migration-completed",
      });
      return prepareAnonymousRecoveryArtifact({
        authMode: input.authMode,
        catalog: input.storage.catalog,
        custodyBackend: input.storage.provider.backend,
        identity: input.identity,
        principalId: provisioned.principalId,
        service: input.service,
      });
    }

    if (input.authMode === "none") {
      return recoveryAccess(
        legacy.status === "corrupt"
          ? "legacy-device-corrupt"
          : legacy.status === "unsupported"
            ? "legacy-device-unsupported"
            : native?.device
              ? "anonymous-binding-missing"
              : "anonymous-device-missing",
      );
    }
    if (!input.password) {
      return {
        credential: "password",
        reason:
          startup.state().credentialReason === "recover-device"
            ? "recover-device"
            : "authorize-device",
        status: "credential-required",
      };
    }
    startup.emit({ type: "credential-submitted" });
    await authorizeAccountRecovery({
      api: input.api,
      identity: input.identity,
      password: input.password,
      profile: serverProfile.profile,
      service: input.service,
    });
    const provisioned = await provisionNativeInstallationAfterAuthorization({
      identity: input.identity,
      profile,
      storage: input.storage,
    });
    profile = provisioned.profile;
    coordinates = provisioned;
    native = provisioned.native;
    if (startup.state().installationId === null) {
      startup.emit({
        installationId: profile.installationId,
        keyAlias: coordinates.keyAlias,
        type: "installation-ready",
      });
    }
    const binding = await completeAccountRecovery({
      ...input,
      device: native.device!,
      keyAlias: coordinates.keyAlias,
      principalId: provisioned.principalId,
      replaced: provisioned.replaced,
    });
    startup.emit({
      binding: {
        grantRevision: binding.grantRevision,
        keyAlias: binding.keyAlias,
        masterKeyRevision: binding.masterKeyRevision,
        principalId: binding.principalId,
      },
      installationId: profile.installationId,
      type: "account-recovered",
    });
    return { status: "ready" };
  } catch (error) {
    if (
      !["failed", "ready", "recovery-required", "unrecoverable"].includes(
        startup.state().phase,
      )
    ) {
      startup.emit({
        reason:
          error instanceof ClientEncryptionError
            ? error.code
            : "durable-encryption-startup-failed",
        retryable:
          !(error instanceof ClientEncryptionError) ||
          error.code === "storage-unavailable",
        type: "failed",
      });
    }
    throw error;
  }
}
