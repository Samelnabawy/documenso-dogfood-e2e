# Our tests (Robotesta)

Written with `@robotesta/playwright-kit` (`../vendor/playwright-kit`, from robotesta-platform; see its `SOURCE.md`).
They test the running copy from outside, through the browser only, at `localhost:3000`.

| Test | Checks |
|---|---|
| `tests/auth.setup.ts` | signs in `example@documenso.com` (Documenso's seed user) once; the kit keeps the session in `.auth/` |
| `tests/documents.spec.ts` | a signed-in user lands on the documents list |
| `tests/signin.spec.ts` | a wrong password does not sign in |

## Run on your machine

With the copy running at `localhost:3000` and seeded (`npm run prisma:seed` in the copy):

```sh
cd robotesta
npm install
npx playwright install chromium
cp .env.example .env
ROBOTESTA_KIT_UNSIGNED_LOCAL=true npx playwright test
```

## In CI: not yet

The kit refuses to run in CI unless `robotesta.env.yml` is signed by Robotesta (`robotesta.env.yml.sig`,
Robotesta's key is built into the kit). The unsigned escape above works only on a person's machine.
Robotesta writes the signed file into this repository once the repository is connected to a Robotesta
project; until then the workflow runs Documenso's tests only.
