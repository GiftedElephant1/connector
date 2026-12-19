import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { ActionValues } from '../server/action-types';
import { validateValues } from '../server/actions';
import { ProviderError } from '../server/provider-types';
import { workspaceCalendarActions } from '../server/workspace-calendar';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const credential = { accessToken: 'private-calendar-token' };
const interval = { start: '2027-03-15T09:00:00-04:00', end: '2027-03-15T10:00:00-04:00' };
const create = { ...interval, title: 'Project review' };
const eventId = 'abc123_20270315T130000Z';
const calendarId = 'team+work@group.calendar.google.com';
const event = {
  id: eventId, status: 'confirmed', summary: create.title, htmlLink: 'https://calendar.google.com/calendar/event?eid=abc123',
  start: { dateTime: interval.start }, end: { dateTime: interval.end }, privateDebug: credential.accessToken,
};
const meetLink = 'https://meet.google.com/abc-defg-hij';
const collection = '/calendar/v3/calendars/primary/events';

async function run(id: string, input: ActionValues, assertCurrent?: () => void) {
  const action = workspaceCalendarActions.find(entry => entry.definition.id === id);
  assert.ok(action);
  const result = await action.execute(credential, validateValues(action, input), {}, assertCurrent);
  assert.equal(JSON.stringify(result).includes(credential.accessToken), false);
  return result;
}

function mock(...responses: Response[]) {
  const calls: { url: URL; init: RequestInit }[] = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    assert.equal(url.origin, 'https://www.googleapis.com');
    assert.equal(url.href.includes(credential.accessToken), false);
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${credential.accessToken}`);
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal);
    const response = responses.shift();
    assert.ok(response, 'Unexpected request');
    return response;
  };
  return calls;
}

function payload(init: RequestInit) {
  assert.match(new Headers(init.headers).get('content-type') ?? '', /^application\/json/);
  return JSON.parse(String(init.body));
}

function verifyWrite(call: { url: URL; init: RequestInit }, method: string, path: string) {
  assert.equal(call.init.method, method);
  assert.equal(call.url.pathname, path);
  assert.equal(call.url.searchParams.get('sendUpdates'), 'all');
  if (method !== 'DELETE') assert.equal(call.url.searchParams.get('conferenceDataVersion'), '1');
}

test('Calendar exposes only read operations or confirmed writes with no scheduled publishing', () => {
  const reads = ['check-availability', 'get-event', 'list-events'];
  const writes = ['cancel-event', 'create-event', 'invite-attendees', 'update-event'];
  assert.deepEqual(workspaceCalendarActions.map(action => action.definition.id).sort(), [...reads, ...writes].sort());
  for (const { provider, definition } of workspaceCalendarActions) {
    assert.equal(provider, 'calendar');
    assert.equal(definition.kind, reads.includes(definition.id) ? 'read' : 'write');
    assert.ok(!definition.schedulable);
  }
});

test('Calendar checks the selected calendars together and distinguishes free time from each busy period', async () => {
  const busy = [
    { start: '2027-03-15T13:00:00Z', end: '2027-03-15T13:10:00Z' },
    { start: '2027-03-15T13:30:00Z', end: '2027-03-15T13:50:00Z' },
  ];
  const calls = mock(Response.json({ calendars: { primary: { busy: [] }, [calendarId]: { busy } } }));
  const result = await run('check-availability', { ...interval, calendarIds: calendarId, timeZone: 'America/New_York' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/calendar/v3/freeBusy');
  assert.equal(calls[0].init.method, 'POST');
  const body = payload(calls[0].init);
  assert.equal(body.timeMin, interval.start);
  assert.equal(body.timeMax, interval.end);
  assert.equal(body.timeZone, 'America/New_York');
  assert.deepEqual(body.items, [{ id: 'primary' }, { id: calendarId }]);
  assert.deepEqual(result.items, [
    { calendarId: 'primary', available: true, ...interval },
    ...busy.map(period => ({ calendarId, available: false, ...period })),
  ]);
});

test('Calendar never reports availability from partial, failed or malformed free/busy responses', async () => {
  mock(Response.json({ timeMin: interval.end, calendars: { primary: { busy: [] } } }));
  await assert.rejects(run('check-availability', interval), ProviderError);
  for (const entry of [undefined, {}, { busy: [], errors: [{ reason: 'notFound' }] }, { busy: [null] },
    { busy: [{ start: 'invalid', end: interval.end }] }, { busy: [{ start: interval.end, end: interval.start }] }]) {
    mock(Response.json({ calendars: { primary: { busy: [] }, [calendarId]: entry } }));
    await assert.rejects(run('check-availability', { ...interval, calendarIds: calendarId }), ProviderError);
  }
});

test('Calendar lists expanded events in time order and encodes calendar IDs and pagination', async () => {
  const query = 'A & B';
  const pageToken = 'a+/=b';
  const calls = mock(Response.json({ items: [event], nextPageToken: 'next-page' }));
  const result = await run('list-events', { ...interval, calendarId, query, pageToken });
  const { url, init } = calls[0];
  assert.equal(init.method, 'GET');
  assert.equal(url.pathname, `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
  for (const [name, value] of Object.entries({ timeMin: interval.start, timeMax: interval.end, q: query, pageToken, singleEvents: 'true', orderBy: 'startTime' })) {
    assert.equal(url.searchParams.get(name), value);
  }
  assert.equal(result.items?.[0].eventId, eventId);
  assert.equal(result.items?.[0].title, create.title);
  assert.equal(result.items?.[1].nextPageToken, 'next-page');
});

test('Calendar reads a specific occurrence and returns only trusted Calendar and Meet links', async () => {
  const calls = mock(
    Response.json({ ...event, conferenceData: { entryPoints: [{ entryPointType: 'video', uri: meetLink }] } }),
    Response.json({ ...event, hangoutLink: 'https://meet.google.com.evil.example/abc-defg-hij', htmlLink: 'https://calendar.google.com@evil.example/calendar/event' }),
  );
  const result = await run('get-event', { eventId });
  assert.equal(calls[0].url.pathname, `${collection}/${eventId}`);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(result.link, event.htmlLink);
  assert.equal(result.items?.[0].meetLink, meetLink);
  assert.equal(result.items?.[0].meetStatus, 'ready');
  const unsafe = await run('get-event', { eventId });
  assert.equal(JSON.stringify(unsafe).includes('evil.example'), false);
});

test('Calendar identifies the organizer and series before editing, with explicit detail truncation', async () => {
  const description = 'a'.repeat(8000);
  mock(
    Response.json({ ...event, description, organizer: { email: calendarId, self: true }, recurrence: ['RRULE:FREQ=WEEKLY'] }),
    Response.json({ ...event, description: description + 'b', organizer: { email: calendarId }, guestsCanSeeOtherGuests: false, recurringEventId: 'series123' }),
  );
  const series = (await run('get-event', { eventId })).items![0];
  assert.equal(series.organizerEmail, calendarId);
  assert.equal(series.organizerSelf, true);
  assert.equal(series.isSeries, true);
  assert.equal(series.description, description);
  assert.equal(series.descriptionTruncated, false);
  const instance = (await run('get-event', { eventId })).items![0];
  assert.equal(instance.organizerSelf, false);
  assert.equal(instance.isSeries, false);
  assert.equal(instance.recurringEventId, 'series123');
  assert.equal(instance.descriptionTruncated, true);
  assert.equal(instance.attendeesOmitted, true);
});

test('Calendar creates timed events with invitations and a fresh Google Meet request per event', async () => {
  const calls = mock(Response.json({ ...event, hangoutLink: meetLink }), Response.json({ ...event, id: 'def456' }));
  const details = { location: 'Room A', description: 'Agenda and minutes' };
  const result = await run('create-event', { ...create, ...details, calendarId, timeZone: 'America/New_York', attendees: 'sam@example.com, lee+work@example.com' });
  verifyWrite(calls[0], 'POST', `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
  const body = payload(calls[0].init);
  const request = body.conferenceData.createRequest;
  assert.deepEqual(request.conferenceSolutionKey, { type: 'hangoutsMeet' });
  assert.match(request.requestId, /^[\da-f-]{36}$/i);
  assert.deepEqual(body, {
    summary: create.title, ...details,
    start: { dateTime: interval.start, timeZone: 'America/New_York' }, end: { dateTime: interval.end, timeZone: 'America/New_York' },
    attendees: [{ email: 'sam@example.com' }, { email: 'lee+work@example.com' }], conferenceData: { createRequest: request },
  });
  assert.equal(result.items?.[0].eventId, eventId);
  assert.equal(result.items?.[0].meetLink, meetLink);
  assert.equal(result.link, event.htmlLink);
  const second = await run('create-event', create);
  assert.notEqual(payload(calls[1].init).conferenceData.createRequest.requestId, request.requestId);
  assert.equal(second.items?.[0].meetStatus, 'unconfirmed');
});

test('Calendar reports asynchronous or failed Meet creation without repeating an accepted event write', async () => {
  for (const [statusCode, expected] of [['pending', 'pending'], ['failure', 'failed']]) {
    const calls = mock(Response.json({ ...event, conferenceData: { createRequest: { status: { statusCode } } } }));
    const result = await run('create-event', create);
    assert.equal(result.items?.[0].eventId, eventId);
    assert.equal(result.items?.[0].meetStatus, expected);
    assert.ok(!result.items?.[0].meetLink);
    assert.equal(calls.length, 1);
  }
});

test('Calendar supports all-day events with an exclusive end and an explicit Meet opt-out', async () => {
  const calls = mock(Response.json({ ...event, start: { date: '2027-03-15' }, end: { date: '2027-03-16' } }));
  const result = await run('create-event', { ...create, start: '2027-03-15', end: '2027-03-16', addMeet: 'false' });
  verifyWrite(calls[0], 'POST', collection);
  assert.deepEqual(payload(calls[0].init), { summary: create.title, start: { date: '2027-03-15' }, end: { date: '2027-03-16' } });
  assert.equal(result.items?.[0].meetStatus, 'none');
});

test('Calendar edits only supplied fields and can request Meet when rescheduling', async () => {
  const calls = mock(Response.json(event), Response.json(event));
  await run('update-event', { eventId, location: 'Room B' });
  verifyWrite(calls[0], 'PATCH', `${collection}/${eventId}`);
  assert.deepEqual(payload(calls[0].init), { location: 'Room B' });
  await run('update-event', { eventId, ...interval, addMeet: 'true' });
  verifyWrite(calls[1], 'PATCH', `${collection}/${eventId}`);
  const body = payload(calls[1].init);
  assert.deepEqual(body.start, event.start);
  assert.deepEqual(body.end, event.end);
  assert.equal(body.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet');
});

const guest = { email: 'sam@example.com', responseStatus: 'accepted', optional: true, comment: 'See you there' };
const existing = { ...event, etag: '"123456"', attendees: [guest] };
const invite = { eventId, attendees: 'SAM@example.com, lee@example.com' };

test('Calendar invites new guests with a conditional patch and preserves existing guest responses', async () => {
  const attendees = [guest, { email: 'Lee@example.com' }];
  const calls = mock(Response.json({ ...existing, guestsCanSeeOtherGuests: false, organizer: { self: true } }), Response.json({ ...event, attendees }));
  await run('invite-attendees', { eventId, attendees: 'SAM@example.com, Lee@example.com' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].url.pathname, `${collection}/${eventId}`);
  verifyWrite(calls[1], 'PATCH', `${collection}/${eventId}`);
  assert.equal(new Headers(calls[1].init.headers).get('if-match'), existing.etag);
  assert.deepEqual(payload(calls[1].init), { attendees });
});

test('Calendar stops on concurrent changes without resending or overwriting newer invitations', async () => {
  const calls = mock(Response.json(existing), Response.json({ error: credential.accessToken }, { status: 412 }));
  await assert.rejects(run('invite-attendees', invite), (error: unknown) => error instanceof ProviderError && !error.message.includes(credential.accessToken));
  assert.deepEqual(calls.map(call => call.init.method), ['GET', 'PATCH']);
});

test('Calendar skips existing guests and aborts invitations for incomplete guest lists or revoked access', async () => {
  const calls = mock(Response.json(existing));
  await run('invite-attendees', { eventId, attendees: guest.email });
  assert.equal(calls.length, 1);
  for (const change of [{ attendeesOmitted: true }, { etag: undefined }, { status: 'cancelled' }, { attendees: [guest, null] },
    { attendees: [{ ...guest, asyncOperation: 'inProgress' }] }, { guestsCanSeeOtherGuests: false, organizer: { self: false } }]) {
    const blocked = mock(Response.json({ ...existing, ...change }));
    await assert.rejects(run('invite-attendees', invite), ProviderError);
    assert.equal(blocked.length, 1);
  }
  const revoked = mock(Response.json(existing));
  await assert.rejects(run('invite-attendees', invite, () => { throw new ProviderError('Revoked', 403); }), /Revoked/);
  assert.equal(revoked.length, 1);
});

test('Calendar cancellations notify guests and accept an empty 204 response', async () => {
  const calls = mock(new Response(null, { status: 204 }), Response.json({ error: credential.accessToken }));
  await run('cancel-event', { eventId });
  verifyWrite(calls[0], 'DELETE', `${collection}/${eventId}`);
  assert.equal(calls[0].init.body, undefined);
  await assert.rejects(run('cancel-event', { eventId }), ProviderError);
  assert.equal(calls.length, 2);
});

test('Calendar rejects invalid intervals, guests, paths and empty edits before any request', async () => {
  const calls = mock();
  const emails = (count: number) => Array.from({ length: count }, (_, index) => `guest${index}@example.com`).join(',');
  const invalid: [string, ActionValues][] = [
    ['check-availability', { ...interval, calendarIds: 'good@example.com,../bad' }],
    ['check-availability', { ...interval, calendarIds: emails(50) }],
    ['list-events', { ...interval, start: '2027-03-15T09:00:00' }],
    ['create-event', { ...create, start: '2027-03-15T09:00-04:00' }],
    ['create-event', { ...create, start: '2027-02-30T00:00:00Z' }],
    ['create-event', { ...create, start: '2027-03-15' }],
    ['create-event', { ...create, start: '2027-03-15T14:30:00Z' }],
    ['create-event', { ...create, timeZone: 'Nowhere/Else' }],
    ['create-event', { ...create, attendees: 'ok@example.com\r\nBcc: bad@example.com' }],
    ['create-event', { ...create, attendees: emails(201) }],
    ['create-event', { ...create, addMeet: 'sometimes' }],
    ['update-event', { eventId, end: interval.end }],
    ['update-event', { eventId }],
    ['invite-attendees', { eventId, attendees: 'not-an-address' }],
    ['get-event', { eventId: '../events' }],
    ['cancel-event', { eventId: 'abc?sendUpdates=none' }],
    ['cancel-event', { eventId, calendarId: 'https://evil.example' }],
    ['cancel-event', { eventId, calendarId: '..' }],
  ];
  for (const [id, input] of invalid) await assert.rejects(run(id, input), ProviderError);
  assert.equal(calls.length, 0);
});

test('Calendar requires a confirmed event and does not expose upstream errors or repeat failed writes', async () => {
  mock(Response.json({ ...event, id: 'differentEvent' }));
  await assert.rejects(run('update-event', { eventId, title: 'Rescheduled' }), ProviderError);
  for (const response of [Response.json({}), Response.json({ error: credential.accessToken }), Response.json({ message: credential.accessToken }, { status: 403 })]) {
    const calls = mock(response);
    await assert.rejects(run('create-event', create), (error: unknown) => error instanceof ProviderError && !error.message.includes(credential.accessToken));
    assert.equal(calls.length, 1);
  }
});
