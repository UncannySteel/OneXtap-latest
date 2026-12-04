// E2E only: the extension built for the e2e suites trusts TEST_PUBLIC_KEY, and
// the stubbed /api/forms-pass signs with TEST_PRIVATE_KEY through the server's
// own signer. Its private half is public here, so build:release refuses this
// public key.
import { signFormsPass } from '../../../server/lib/formsPass.js';

export const TEST_PRIVATE_KEY = 'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgMLaVQIYcXk5aa+YJKc+51/R0V+zU2foBw5rE8GrQE8ShRANCAAT+yffgBSovtYrZZW+jGqVVNvI6KalYr5RZTBhwTSqhUDA8y7SKmRfNYl4fqj6fCGKQd3UjRDVeOGj/9pJJg8Kb';
export const TEST_PUBLIC_KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE/sn34AUqL7WK2WVvoxqlVTbyOimpWK+UWUwYcE0qoVAwPMu0ipkXzWJeH6o+nwhikHd1I0Q1Xjho//aSSYPCmw==';

export const testFormsPass = (now = Date.now()) => signFormsPass({ privateKey: TEST_PRIVATE_KEY, now }).pass;
