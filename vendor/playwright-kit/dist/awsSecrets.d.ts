/**
 * The customer's own AWS Secrets Manager as a secret source (P8-3; owner decision 5, 25 Nov 2026): the client behind the
 * `aws-secrets-manager` provider (secrets.ts). One GetSecretValue per `secret:NAME`, signed with AWS Signature V4 over
 * `node:crypto` (no AWS SDK: the kit keeps one runtime dependency), with the identity the team's own pipeline already
 * holds: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and, for a role, AWS_SESSION_TOKEN (what an OIDC role step or an
 * instance role leaves in the environment). It reads those three values from the run's INITIAL environment (as the
 * vault client reads its token), so repository code cannot swap the identity. The region comes from the signed file,
 * never from the environment. Robotesta is not involved: the value goes from the customer's AWS to the test.
 *
 * Errors carry the code and the secret's NAME only, never a value, a key, a token or an AWS answer's body.
 */
/** The identity that signs. */
export interface AwsCredentialsValue {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
}
/** One POST with the given headers; answers the status and body. Injectable for tests (nothing then calls AWS). */
export type AwsTransport = (host: string, headers: Record<string, string>, body: string) => Promise<{
    status: number;
    body: string;
}>;
export interface AwsSecretsClientOptions {
    region: string;
    /** Default: the run's initial environment (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN). */
    credentials?: () => AwsCredentialsValue | undefined;
    transport?: AwsTransport;
    now?: () => Date;
}
/** The reader the provider uses: the secret's string, or a KitError. */
export interface AwsSecretsClient {
    getSecretString(secretId: string, name: string): Promise<string>;
}
/** The SigV4 headers of one Secrets Manager GetSecretValue call (exported for the test against AWS's own algorithm). */
export declare function signGetSecretValue(params: {
    host: string;
    region: string;
    body: string;
    credentials: AwsCredentialsValue;
    now: Date;
}): Record<string, string>;
/**
 * The client for one region.
 *
 * @param options the region (checked), and the injectable identity, transport and clock.
 * @returns the client; the identity is read on each call, so a client made where no identity exists fails only when a
 *   secret is asked for.
 * @throws KitError SECRET_PROVIDER_FAILED for a region that is not an AWS region (the signed file's value is checked
 *   again here); from getSecretString: AWS_CREDENTIALS_NOT_CONFIGURED (no key pair in the initial environment),
 *   SECRET_NOT_FOUND (the secret does not exist, or is scheduled for deletion), SECRET_PROVIDER_FAILED (any other
 *   refusal or failure, with the HTTP status only)
 */
export declare function createAwsSecretsClient(options: AwsSecretsClientOptions): AwsSecretsClient;
