/**
 * Robotesta's Ed25519 public key, compiled into the kit (owner/orchestrator decision Q22 (a) on
 * PR #1349): in CI and in Robotesta's sandbox this key, and only this key, verifies
 * robotesta.env.yml; ROBOTESTA_ENV_PUBLIC_KEY is accepted only on a person's own machine.
 *
 * The public half of ROBOTESTA_ENV_SIGNING_KEY (U-T2-S1-23, services/api/src/managedTestRepository/envSigning.ts),
 * generated on the production app server on 7 Nov 2026; the private key never left it. The value is an SPKI PEM.
 * Tests build a copy of the kit with a test key in this file; nothing at run time can replace it.
 */
export declare const ROBOTESTA_PUBLIC_KEY_PEM = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAhARB2zYFd6Mmr6IgSEpmNPrX6F4fwxugPpK/eGf5CsQ=\n-----END PUBLIC KEY-----\n";
