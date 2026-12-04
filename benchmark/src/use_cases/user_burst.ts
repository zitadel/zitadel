import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { Config } from '../config';
import { loginByUsernamePassword } from '../login_ui';
import { createOrg, Org, removeOrg } from '../org';
import url from '../url';
import { addHuman, deleteUser, User } from '../user';

// Creates users at a fixed rate without waiting for them to become readable, watches the
// user projection catch up, then deletes them at a fixed rate and watches again.
// The rates are fixed instead of VU driven so the client keeps sending however far the
// projection falls behind, like a client that does not read its own writes.
const createRate = Number(__ENV.BURST_CREATE_RATE || 200);
const createSeconds = Number(__ENV.BURST_CREATE_SECONDS || 500);
const drainSeconds = Number(__ENV.BURST_DRAIN_SECONDS || 600);
const deleteRate = Number(__ENV.BURST_DELETE_RATE || 100);
// A delete rate of 0 skips the delete phase.
const deleteSeconds = deleteRate > 0 ? Math.ceil((createRate * createSeconds) / deleteRate) : 0;

export const options = {
  scenarios: {
    create: {
      executor: 'constant-arrival-rate',
      exec: 'create',
      rate: createRate,
      timeUnit: '1s',
      duration: `${createSeconds}s`,
      preAllocatedVUs: createRate,
      maxVUs: createRate * 4,
    },
    ...(deleteRate > 0 && {
      remove: {
        executor: 'constant-arrival-rate',
        exec: 'remove',
        rate: deleteRate,
        timeUnit: '1s',
        duration: `${deleteSeconds}s`,
        startTime: `${createSeconds + drainSeconds}s`,
        preAllocatedVUs: deleteRate * 2,
        maxVUs: deleteRate * 6,
      },
    }),
    observe: {
      executor: 'constant-arrival-rate',
      exec: 'observe',
      rate: 1,
      timeUnit: '5s',
      duration: `${createSeconds + drainSeconds + (deleteRate > 0 ? deleteSeconds + drainSeconds : 0)}s`,
      preAllocatedVUs: 2,
      maxVUs: 4,
    },
  },
};

type SetupData = {
  tokens: { accessToken?: string };
  org: Org;
};

export async function setup(): Promise<SetupData> {
  const tokens = loginByUsernamePassword(Config.admin as User);
  console.info('setup: admin signed in');

  const org = await createOrg(tokens.accessToken!);
  console.info(`setup: org (${org.organizationId}) created`);

  return { tokens, org };
}

// The n-th created user gets the id <orgId>-<n>, so remove can address it without listing.
const userId = (org: Org) => `${org.organizationId}-${exec.scenario.iterationInTest}`;

export async function create(data: SetupData) {
  const id = userId(data.org);
  await addHuman(`burst-${id}`, data.org, data.tokens.accessToken!, id);
}

export async function remove(data: SetupData) {
  await deleteUser(userId(data.org), data.org, data.tokens.accessToken!);
}

// Listing users does not trigger the user projection, so this shows how far it is behind
// instead of waiting for it to catch up.
const visibleUsers = new Trend('visible_users');
export function observe(data: SetupData) {
  const res = http.post(
    url('/v2/users'),
    JSON.stringify({
      query: { limit: 1 },
      queries: [{ organizationIdQuery: { organizationId: data.org.organizationId } }],
    }),
    {
      tags: { name: '/v2/users (count)' },
      headers: {
        authorization: `Bearer ${data.tokens.accessToken}`,
        'Content-Type': 'application/json',
        'x-zitadel-orgid': data.org.organizationId,
      },
    },
  );
  if (check(res, { 'count users is status ok': (r) => r.status >= 200 && r.status < 300 })) {
    // totalResult is omitted when it is zero.
    visibleUsers.add(Number(res.json('details.totalResult') || 0));
  }
}

export function teardown(data: SetupData) {
  removeOrg(data.org, data.tokens.accessToken!);
  console.info('teardown: org removal requested');
}
