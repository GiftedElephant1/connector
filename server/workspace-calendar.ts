import { randomUUID } from 'node:crypto';
import { apiRequest, bearer, records, required, string } from './action-http';
import type { ActionAdapter, ActionField, ActionResult, ActionValues } from './action-types';
import { isObject, type JsonObject } from './provider-http';
import { ProviderError, type Credential } from './provider-types';

const base = 'https://www.googleapis.com/calendar/v3';
const writeOptions = '?sendUpdates=all&conferenceDataVersion=1';
const eventPattern = /^[A-Za-z0-9_-]{1,1024}$/;
const descriptionLimit = 8000;

async function request(credential: Credential, path: string, method = 'GET', data?: JsonObject, etag?: string) {
  const { body } = await apiRequest('Google Calendar', base + path, {
    method,
    headers: { ...bearer(credential), ...(data && { 'content-type': 'application/json' }), ...(etag && { 'if-match': etag }) },
    ...(data && { body: JSON.stringify(data) }),
  }, {
    failure: ({ status }) => {
      if (status === 401 || status === 403) return new ProviderError('Google Calendar denied access. Check Calendar permissions for this account and the selected calendar.', 403);
      if (status === 404 || status === 410) return new ProviderError('Calendar or event unavailable for this account. Check the calendar and event IDs.', 404);
      if (status === 412) return new ProviderError('The event changed before guests could be added. Read the latest event before inviting again.', 409);
      if (status === 400) return new ProviderError('Google Calendar rejected this request. Check event details and whether this calendar supports Google Meet.');
      if (status === 429) return new ProviderError('Google Calendar is rate limiting requests. Check Calendar before retrying a write.', 429);
      return new ProviderError(`Google Calendar could not complete the request (HTTP ${status}). Check Calendar before retrying a write.`, 502);
    },
  });
  if (!isObject(body) || body.error !== undefined) throw new ProviderError('Google Calendar returned an unexpected response. Check Calendar before retrying a write.', 502);
  return body;
}

function calendarId(value: string) {
  // Email, shared/resource calendar or the "primary" alias. Encode even valid IDs
  // since Google uses characters such as # in some public calendar addresses.
  if (!/^[A-Za-z0-9_+.#@-]{1,512}$/.test(value) || /^\.+$/.test(value)) throw new ProviderError('Use a Google Calendar ID without a URL or path.');
  return value;
}
function events(values: ActionValues) {
  return `/calendars/${encodeURIComponent(calendarId(values.calendarId || 'primary'))}/events`;
}
function event(values: ActionValues) {
  const id = required(values, 'eventId');
  if (!eventPattern.test(id)) throw new ProviderError('Use the event ID from list-events, without a URL or path.');
  return `${events(values)}/${id}`;
}

function validDate(value: string) {
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}
function validInstant(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
    && validDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}
function interval(values: ActionValues, allowAllDay = false) {
  const start = required(values, 'start');
  const end = required(values, 'end');
  const allDay = allowAllDay && validDate(start) && validDate(end);
  if (!allDay && (!validInstant(start) || !validInstant(end))) {
    throw new ProviderError('Use RFC 3339 start and end times including seconds and a timezone offset, e.g. 2027-05-04T09:00:00-04:00.' +
      (allowAllDay ? ' For all-day events supply two YYYY-MM-DD dates with an exclusive end.' : ''));
  }
  if (Date.parse(end) <= Date.parse(start)) throw new ProviderError('End must be after start.');
  const zone: Record<string, string> = {};
  if (values.timeZone) {
    if (allDay) throw new ProviderError('Leave timeZone empty for all-day events.');
    if (!/^[A-Za-z][A-Za-z0-9_+./-]{0,99}$/.test(values.timeZone)) throw new ProviderError('Use an IANA time zone such as Europe/Paris.');
    try { new Intl.DateTimeFormat('en', { timeZone: values.timeZone }); }
    catch { throw new ProviderError('Use an IANA time zone such as Europe/Paris.'); }
    zone.timeZone = values.timeZone;
  }
  return { start, end, allDay, zone };
}

async function availability(credential: Credential, values: ActionValues): Promise<ActionResult> {
  const { start, end, zone } = interval(values);
  const extra = values.calendarIds ? values.calendarIds.split(',').map(value => calendarId(value.trim())) : [];
  const ids = [...new Set([calendarId(values.calendarId || 'primary'), ...extra])];
  if (ids.length > 50) throw new ProviderError('Check at most 50 calendars per request.');
  const { calendars, timeMin, timeMax } = await request(credential, '/freeBusy', 'POST', {
    timeMin: start, timeMax: end, ...zone, items: ids.map(id => ({ id })),
  });
  if ((timeMin !== undefined && (!validInstant(timeMin) || Date.parse(timeMin) !== Date.parse(start))) ||
      (timeMax !== undefined && (!validInstant(timeMax) || Date.parse(timeMax) !== Date.parse(end)))) {
    throw new ProviderError('Google returned a different time range. Availability is unknown.', 502);
  }
  const items: NonNullable<ActionResult['items']> = [];
  let busy = false;
  for (const id of ids) {
    // The API can return HTTP 200 with errors on individual calendars. Only an
    // explicit empty busy array establishes that a calendar is free.
    const result = isObject(calendars) && Object.hasOwn(calendars, id) ? calendars[id] : undefined;
    if (!isObject(result) || !Array.isArray(result.busy) || (result.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length))) {
      throw new ProviderError('Google could not confirm availability for every requested calendar. Check calendar IDs and sharing access.', 502);
    }
    if (!result.busy.length) items.push({ calendarId: id, available: true, start, end });
    for (const slot of result.busy) {
      if (!isObject(slot) || !validInstant(slot.start) || !validInstant(slot.end) || Date.parse(slot.end) <= Date.parse(slot.start)) {
        throw new ProviderError('Google returned an invalid busy interval. Availability is unknown.', 502);
      }
      busy = true;
      items.push({ calendarId: id, available: false, start: slot.start, end: slot.end });
    }
  }
  return { summary: busy ? 'Some calendars are busy. Each unavailable row shows a busy interval.' : 'All requested calendars are free for the full interval.', items };
}

function guestList(value: string) {
  const emails = value.split(',').map(entry => entry.trim());
  const valid = (email: string) => {
    const [local, domain, extra] = email.split('@');
    return email.length <= 254 && local.length <= 64 && !!domain && extra === undefined &&
      /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) && !/^\.|\.\.|\.$/.test(local) &&
      domain.includes('.') && domain.split('.').every(label => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
  };
  if (emails.length > 200 || /[\r\n]/.test(value) || !emails.every(valid)) throw new ProviderError('Use up to 200 comma-separated guest email addresses without names or line breaks.');
  const unique = new Map(emails.map(email => [email.toLowerCase(), { email }]));
  return [...unique.values()];
}

function eventData(values: ActionValues, create: boolean) {
  const body: JsonObject = {};
  if (create || values.title) body.summary = required(values, 'title');
  if (values.location) body.location = values.location;
  if (values.description) body.description = values.description;
  if (create || values.start || values.end || values.timeZone) {
    const { start, end, allDay, zone } = interval(values, true);
    body.start = allDay ? { date: start } : { dateTime: start, ...zone };
    body.end = allDay ? { date: end } : { dateTime: end, ...zone };
  }
  if (create && values.attendees) body.attendees = guestList(values.attendees);
  const addMeet = values.addMeet || String(create);
  if (addMeet === 'true') {
    body.conferenceData = { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } };
  } else if (addMeet !== 'false') throw new ProviderError('Set addMeet to true or false.');
  if (!Object.keys(body).length) throw new ProviderError('Provide at least one event change.');
  return body;
}

function meetLink(value: unknown) {
  return typeof value === 'string' && /^https:\/\/meet\.google\.com\/[A-Za-z0-9-]{1,128}$/.test(value) ? value : '';
}
function eventItem(data: JsonObject, requestedMeet = false) {
  if (typeof data.id !== 'string' || !eventPattern.test(data.id)) throw new ProviderError('Google did not confirm the event ID. Check Calendar before retrying a write.', 502);
  const when = (value: unknown) => isObject(value) ? string(value.dateTime || value.date) : '';
  const conference = isObject(data.conferenceData) ? data.conferenceData : {};
  const request = isObject(conference.createRequest) ? conference.createRequest : {};
  const status = isObject(request.status) ? request.status.statusCode : '';
  const video = records(conference.entryPoints).find(entry => entry.entryPointType === 'video');
  const link = meetLink(data.hangoutLink) || meetLink(video?.uri);
  const meetStatus = status === 'failure' ? 'failed' : status === 'pending' ? 'pending'
    : link ? 'ready' : requestedMeet || status ? 'unconfirmed' : 'none';
  const eventLink = typeof data.htmlLink === 'string' && /^https:\/\/(?:www|calendar)\.google\.com\/calendar\/[^\s]{1,2000}$/.test(data.htmlLink) ? data.htmlLink : '';
  return {
    eventId: data.id, title: string(data.summary), status: string(data.status), location: string(data.location),
    start: when(data.start), end: when(data.end), timeZone: isObject(data.start) ? string(data.start.timeZone) : '',
    meetStatus, meetLink: meetStatus === 'ready' ? link : '', eventLink,
  };
}

function hiddenGuests(data: JsonObject) {
  return data.guestsCanSeeOtherGuests === false && !(isObject(data.organizer) && data.organizer.self === true);
}

function eventDetails(data: JsonObject) {
  const description = typeof data.description === 'string' ? data.description : '';
  const guests = Array.isArray(data.attendees) ? data.attendees : [];
  const attendees = guests.slice(0, 200).filter(isObject).map(guest => string(guest.email)).filter(Boolean);
  return {
    description: description.slice(0, descriptionLimit), descriptionTruncated: description.length > descriptionLimit,
    organizerEmail: isObject(data.organizer) ? string(data.organizer.email) : '',
    organizerSelf: isObject(data.organizer) ? data.organizer.self === true : null,
    isSeries: Array.isArray(data.recurrence) && data.recurrence.length > 0,
    recurringEventId: string(data.recurringEventId),
    attendees: attendees.join(', '),
    attendeesOmitted: !!data.attendeesOmitted || hiddenGuests(data) || guests.length > attendees.length,
  };
}

type EventOptions = { expectedId?: string; requestedMeet?: boolean; details?: boolean };
function eventResult(data: JsonObject, summary: string, { expectedId, requestedMeet, details }: EventOptions): ActionResult {
  const item = eventItem(data, requestedMeet);
  if ((expectedId && item.eventId !== expectedId) || (!details && item.status === 'cancelled')) {
    throw new ProviderError('Google did not confirm this event change. Check Calendar before retrying.', 502);
  }
  if (item.meetStatus === 'pending' || item.meetStatus === 'unconfirmed') summary += ' The Meet link is ' + item.meetStatus + '. Use get-event with this event ID to check again.';
  if (item.meetStatus === 'failed') summary += ' Google could not generate the Meet link.';
  return {
    summary, ...(item.eventLink && { link: item.eventLink }),
    items: [{ ...item, ...(details && eventDetails(data)) }],
  };
}

async function listEvents(credential: Credential, values: ActionValues): Promise<ActionResult> {
  const { start, end, zone } = interval(values);
  const params = new URLSearchParams({
    timeMin: start, timeMax: end, ...zone, singleEvents: 'true', orderBy: 'startTime', maxResults: '25',
    fields: 'nextPageToken,items(id,summary,status,location,start,end,htmlLink,hangoutLink,conferenceData)',
  });
  if (values.query) params.set('q', values.query);
  if (values.pageToken) params.set('pageToken', values.pageToken);
  const body = await request(credential, `${events(values)}?${params}`);
  if (!Array.isArray(body.items) || !body.items.every(isObject)) throw new ProviderError('Google did not return an event list.', 502);
  const items: NonNullable<ActionResult['items']> = body.items.map(entry => eventItem(entry));
  if (body.nextPageToken) items.push({ nextPageToken: string(body.nextPageToken) });
  return { summary: 'Listed calendar events in chronological order.' + (body.nextPageToken ? ' Use the next page token for more.' : ''), items };
}

const invite: ActionAdapter['execute'] = async (credential, values, _env, assertCurrent) => {
  const path = event(values);
  const guests = guestList(required(values, 'attendees'));
  // PATCH replaces an entire array. Retrieve every guest (including RSVP
  // metadata) and require the same event version when appending invitations.
  const current = await request(credential, path + '?fields=id,status,etag,attendees,attendeesOmitted,guestsCanSeeOtherGuests,organizer(self)');
  const existing = current.attendees === undefined ? [] : current.attendees;
  if (current.id !== values.eventId || current.status === 'cancelled' || current.attendeesOmitted || hiddenGuests(current) ||
    !Array.isArray(existing) || !existing.every(guest => isObject(guest) && typeof guest.email === 'string' && guest.email && !guest.asyncOperation) ||
    typeof current.etag !== 'string' || !/^"[^"\x00-\x1f\x7f]{1,256}"$/.test(current.etag)) {
    throw new ProviderError('Cannot safely update this event. Check its status, version and complete guest list in Google Calendar.', 409);
  }
  const known = new Set(existing.map(guest => guest.email.toLowerCase()));
  const additions = guests.filter(guest => !known.has(guest.email.toLowerCase()));
  if (!additions.length) return { summary: 'All guests are already invited. No invitations sent.', items: [{ eventId: values.eventId, added: 0 }] };
  if (existing.length + additions.length > 200) throw new ProviderError('Adding these guests would exceed the 200-attendee limit.');
  assertCurrent?.();
  const updated = await request(credential, path + writeOptions, 'PATCH', { attendees: [...existing, ...additions] }, current.etag);
  return eventResult(updated, `Added ${additions.length} ${additions.length === 1 ? 'guest' : 'guests'} and requested invitation updates.`, { expectedId: values.eventId });
};

const calendar: ActionField = { name: 'calendarId', label: 'Calendar ID (default: primary)', type: 'text', default: 'primary', maxLength: 512 };
const eventId: ActionField = { name: 'eventId', label: 'Event ID from list-events', type: 'text', required: true, maxLength: 1024 };
const attendees: ActionField = { name: 'attendees', label: 'Guest email addresses (comma-separated, up to 200)', type: 'text' };
const times = (forEvent = false, required = true): ActionField[] => [
  ...['start', 'end'].map((name): ActionField => ({
    name, label: name === 'start' ? 'Start (inclusive)' : 'End (exclusive)', type: forEvent ? 'text' : 'datetime', required,
    help: 'RFC 3339 with seconds and offset, e.g. 2027-05-04T09:00:00-04:00.' + (forEvent ? ' Use two YYYY-MM-DD dates for all-day events.' : ''),
  })),
  { name: 'timeZone', label: 'IANA time zone for timed intervals (optional)', type: 'text', placeholder: 'Europe/Paris' },
];
const eventFields = (create: boolean): ActionField[] => [
  { name: 'title', label: 'Event title', type: 'text', required: create, maxLength: 1000 },
  ...times(true, create),
  { name: 'location', label: 'Location', type: 'text', maxLength: 1000 },
  { name: 'description', label: 'Description', type: 'textarea', preserveWhitespace: true, maxLength: descriptionLimit },
  { name: 'addMeet', label: 'Request a new Google Meet link', type: 'select', default: String(create),
    options: [{ value: 'true', label: 'Generate a new link' }, { value: 'false', label: create ? 'No Meet request' : 'Keep current conferencing' }] },
];

function action(id: string, label: string, kind: 'read' | 'write', description: string, fields: ActionField[], execute: ActionAdapter['execute']): ActionAdapter {
  return { provider: 'calendar', definition: { id, label, group: 'publishing', kind, description, fields: [calendar, ...fields] }, execute };
}

export const workspaceCalendarActions: ActionAdapter[] = [
  action('check-availability', 'Check availability', 'read', 'Check a time range for busy intervals on up to 50 calendars, without event details.', [
    ...times(), { name: 'calendarIds', label: 'Additional calendar IDs or emails, comma-separated', type: 'text' },
  ], availability),
  action('list-events', 'List events', 'read', 'Find up to 25 events and recurring instances overlapping a time range, including their IDs and Meet links.', [
    ...times(), { name: 'query', label: 'Search text (optional)', type: 'text', maxLength: 1000 },
    { name: 'pageToken', label: 'Next page token (optional)', type: 'text', maxLength: 2000 },
  ], listEvents),
  action('get-event', 'Get event', 'read', 'Read event details, organizer, guests and the current Google Meet link or generation status. Check organizerSelf and isSeries before cancelling.', [eventId], async (credential, values) =>
    eventResult(await request(credential, event(values)), 'Read calendar event.', { expectedId: values.eventId, details: true })),
  action('create-event', 'Create event', 'write', 'Create an event and send invitations to guests. Automatically request a Google Meet link unless addMeet is false.', [...eventFields(true), attendees], async (credential, values) => {
    const data = eventData(values, true);
    const response = await request(credential, events(values) + writeOptions, 'POST', data);
    return eventResult(response, data.attendees ? 'Created event and requested guest invitations.' : 'Created event.', { requestedMeet: !!data.conferenceData });
  }),
  action('update-event', 'Edit event', 'write', 'Change only supplied fields and notify guests. Supply both times to reschedule. Set addMeet to true only for a new link. Use invite-attendees to add guests.', [eventId, ...eventFields(false)], async (credential, values) => {
    const data = eventData(values, false);
    const response = await request(credential, event(values) + writeOptions, 'PATCH', data);
    return eventResult(response, 'Updated event and requested guest notifications.', { expectedId: values.eventId, requestedMeet: !!data.conferenceData });
  }),
  action('invite-attendees', 'Invite guests', 'write', 'Add guests, keeping existing guests and responses. Google sends invitation updates to guests.', [eventId, { ...attendees, required: true }], invite),
  action('cancel-event', 'Cancel event', 'write', 'Delete this event and request cancellation notices for all guests. Use the organizer’s calendar to cancel for everyone. A series ID affects the whole series.', [eventId], async (credential, values) => {
    const response = await request(credential, event(values) + '?sendUpdates=all', 'DELETE');
    if (Object.keys(response).length) throw new ProviderError('Google did not confirm cancellation. Check Calendar before retrying.', 502);
    return { summary: 'Removed event from the selected calendar and requested guest notifications.', items: [{ eventId: values.eventId, status: 'cancelled' }] };
  }),
];
