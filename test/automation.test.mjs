import ical from 'node-ical';



import path, { parse } from 'path';
import { test, mock, afterEach, it, beforeEach } from 'node:test'
import assert from 'assert'
import { BadRequestError } from '../api/exceptions/BadRequestError.mjs'
import { isValidUrl } from '../libs/parsers/web-parsers/utils/utils.mjs';
import { getEventModel } from '../libs/parsers/web-parsers/models.mjs';

const mockLogger = {
    info: mock.fn(async () => {}),
    error: mock.fn(async () => {}),
    success: mock.fn(async () => {}),
    warning: mock.fn(async () => {}),
};
const mockConvertUrlToBase64 = mock.fn(async () => ({ base64: 'mockbase64', extension: 'jpg', type: 'image/jpg' }));
const mockFetchImageValidator = mock.fn(async () => null);
const mockScrapWeb = mock.fn()
const executeScrapWeb = mock.fn()
const mockConvertBase64DataUrlToBase64 = mock.fn()
const mockImportedEventAlreadyExists = mock.fn(async () => null)
const mockUpdateImportedEvent = mock.fn(async () => null)
const mockCreateImportedEvent = mock.fn(async () => null)
const mockCreateHash = () => ({
    update: () => ({
        digest: () => 'mocked_hash'
    })
});
const mockAutomation = {
    id: 1,
    getAuthorization: async () => ({
        getApplication: async () => ({})
    })
}
const mockNow = new Date('2026-01-01T00:00:00.000Z')
const mockGetCurrentDate = mock.fn(() => new Date(mockNow))
const mockGetCurrentTimestamp = mock.fn(() => mockNow.getTime())
const mockRefreshOnExpired = mock.fn(async () => null)
const mockScrapIcs = mock.fn(async () => null)

mock.module('node:crypto', {
    exports: {
        createHash: mockCreateHash
    }
})
mock.module('../models/Automation.mjs', {
    exports: {
        exists: () => null,
        save: () => null,
        listActive: async () => ([
            {
                type: 'ics',
                id: 'test-automation',
                url: 'https://example.com/calendar.ics',
                getAuthorization: async () => ({ getApplication: async () => ({}) }),
            },
            // { id: 'automation-2', type: 'fb' },
            // { id: 'automation-3', type: 'unknown' }
        ]),
        findAuthorized: () => null,
        findById: () => null,
        destroy: () => null,    
    }
})
mock.module('../middlewares/utils.mjs', {
    exports: {
        refreshOnExpired: mockRefreshOnExpired,
        requestApi: () => null,
        getCurrentDate: mockGetCurrentDate,
        getCurrentTimestamp: mockGetCurrentTimestamp,
    }
})
mock.module('../libs/AutomationLogger.mjs', {
    exports: { default: mockLogger }
})
mock.module('../api/mobilizon.mjs', {
    exports: {
        saveEvent: () => null,
        getIdentitiesAndGroups: () => null
    }
})
mock.module('../models/AutomationLog.mjs', {
    exports: {
        getLogsByAutomationId: () => null
    }
})
mock.module('../models/ImportedEvent.mjs', {
    exports: {
        alreadyExists: mockImportedEventAlreadyExists,
        create: mockCreateImportedEvent,
        update: mockUpdateImportedEvent
    }
})
mock.module('../libs/parsers/web-parsers/utils/utils.mjs', {
    exports: {
        convertUrlToBase64: mockConvertUrlToBase64,
        fetchImageValidator: mockFetchImageValidator,
        isStringUrl: () => null,
        isValidUrl,
        extractAddressParts: () => null,
        convertBase64DataUrlToBase64: mockConvertBase64DataUrlToBase64
    }
});
mock.module('../libs/scrappers/ics-scrapper/scrapper.mjs', {
    exports: {
        scrap: mockScrapIcs
    }
})
mock.module('../libs/scrappers/page-scrapper/scrapper.mjs', {
    exports: {
        scrap: mockScrapWeb,
        execute: executeScrapWeb
    }
});
mock.module('../libs/parsers/web-parsers/event/default-event-parser.mjs', {
    exports: { default: () => null }
})
mock.module('../libs/parsers/web-parsers/group-events/facebook-group-events-parser.mjs', {
    exports: { default: () => null }
})
mock.module('../libs/parsers/web-parsers/event/facebook-event-parser.mjs', {
    exports: { default: () => null }
})

test('parseIcsEventGenerator returns recurring events', async () => {
    const icalModule = await import('node-ical')

    // Mock expandRecurringEvent to return two occurrences for the input event
    const originalExpand = icalModule.default.expandRecurringEvent
    icalModule.default.expandRecurringEvent = (icsEvent, opts) => {
        const first = { ...icsEvent, start: new Date('2026-08-01T10:00:00.000Z'), end: new Date('2026-08-01T11:00:00.000Z') }
        const second = { ...icsEvent, start: new Date('2026-08-02T10:00:00.000Z'), end: new Date('2026-08-02T11:00:00.000Z') }
        return [first, second]
    }

    const { parseIcsEventGenerator } = await import('../middlewares/automation.mjs')

    const icsEvent = {
        type: 'VEVENT',
        summary: 'Recurring event',
        start: new Date('2026-08-01T10:00:00.000Z'),
        end: new Date('2026-08-01T11:00:00.000Z'),
        uid: 'recurring-uid',
    }

    const automation = { id: 'test-automation' }

    const results = []
    for await (const ev of parseIcsEventGenerator([icsEvent], automation)) {
        results.push(ev)
    }

    // We expect two expanded occurrences + the original event parsed => 3
    assert.strictEqual(results.length, 2)
    // original event should also be yielded last
    assert.strictEqual(new Date(results[0].beginsOn).toISOString(), '2026-08-01T10:00:00.000Z')
    assert.strictEqual(results[0].uid, 'recurring-uid')
    assert.strictEqual(new Date(results[1].beginsOn).toISOString(), '2026-08-02T10:00:00.000Z')
    // Restore original to avoid side-effects on other tests
    icalModule.default.expandRecurringEvent = originalExpand
})
beforeEach(() => {
    mockConvertUrlToBase64.mock.resetCalls()
    mockScrapWeb.mock.resetCalls()
    mockConvertBase64DataUrlToBase64.mock.resetCalls()
    mockScrapWeb.mock.mockImplementation(mock.fn(async () => null))
    executeScrapWeb.mock.mockImplementation(mock.fn(async () => null))
    mockConvertBase64DataUrlToBase64.mock.mockImplementation(mock.fn(() => ({ base64: 'mockbase64', extension: 'jpg', type: 'image/jpg' })))
})

const { parseIcsEvent, saveNewOrModifiedEvent, parseIcsEventGenerator } = await import('../middlewares/automation.mjs');

test('should handle recurring ics events correctly', async () => {
    const automation = { id: 'test-automation' }

    const events = await ical.async.parseFile(path.resolve('./test/ics/calendar-form-2.ics'));
    const eventList = Object.values(events).filter(e => e.type === 'VEVENT');
    const parsedEvents = [];

    for await (const event of parseIcsEventGenerator(eventList, automation)) {
        parsedEvents.push(event);
    }

    assert.strictEqual(parsedEvents.length > 2, true, 'Expected more than two recurring events to be parsed');
    assert.strictEqual(new Set(parsedEvents.map(event => event.uid)).size, parsedEvents.length, 'Each parsed event must have a unique uid');

    assert.strictEqual(parsedEvents[0].uid, 'https://chreode.org/?LesAgitesDuLocalSurRadioActive100Fm-1771349400000');
    assert.strictEqual(new Date(parsedEvents[0].beginsOn).toISOString(), '2026-02-17T17:30:00.000Z');

    assert.strictEqual(parsedEvents[1].uid, 'https://chreode.org/?LesAgitesDuLocalSurRadioActive100Fm-1773768600000');
    assert.strictEqual(new Date(parsedEvents[1].beginsOn).toISOString(), '2026-03-17T17:30:00.000Z');

    assert.strictEqual(parsedEvents.at(-1).uid, 'https://chreode.org/?LesAgitesDuLocalSurRadioActive100Fm-1792517400000');
})

test('should parse and convert ics events to Mobilizon events', async () => {

    const automation = { id: 'test-automation' };
    
    // Get events from ics file
    const events = await ical.async.parseFile(path.resolve('./test/ics/feed-1.ics'));
    const eventList = Object.values(events).filter(e => e.type === 'VEVENT');
    let mbzEvents = [];
    
    // For each event, parse it and convert it to Mobilizon format
    for (const icsEvent of eventList) {
        mbzEvents.push(await parseIcsEvent(icsEvent, automation));
    }

    // The image must be the one from the ics and not the one from the web scrapper
    assert.strictEqual(mbzEvents[0].picture.media.file, 'mockbase64');
    // Dates must be correctly parsed
    assert.strictEqual(new Date(mbzEvents[0].beginsOn).toISOString(), '2026-02-26T14:00:00.000Z');
    assert.strictEqual(new Date(mbzEvents[0].endsOn).toISOString(), '2026-02-26T15:00:00.000Z');
    // Other properties must be correctly parsed from ics
    assert.deepStrictEqual(mbzEvents[0].title, 'Permanence du CRAS Mardi et Jeudi');
    assert.deepStrictEqual(mbzEvents[0].description, "plus d'infos sur : https://toulouse.demosphere.net/rv/34469");
    assert.deepStrictEqual(mbzEvents[0].onlineAddress, 'https://toulouse.demosphere.net/rv/34469');
    assert.deepStrictEqual(mbzEvents[0].status, 'CONFIRMED');
    assert.deepStrictEqual(mbzEvents[0].tags, []);
    assert.deepStrictEqual(mbzEvents[0].visibility, 'UNLISTED');
    assert.deepStrictEqual(mbzEvents[0].metadata, []);
    assert.deepStrictEqual(mbzEvents[0].draft, false);
    assert.deepStrictEqual(mbzEvents[0].uid, 'https://toulouse.demosphere.net/rv/34469');

    // Same for second event, but with no image type
    assert.strictEqual(mbzEvents[1].picture.media.file, 'mockbase64');
    assert.strictEqual(new Date(mbzEvents[1].beginsOn).toISOString(), '2026-02-26T15:00:00.000Z');
    assert.strictEqual(new Date(mbzEvents[1].endsOn).toISOString(), '2026-02-26T16:00:00.000Z');
    assert.deepStrictEqual(mbzEvents[1].title, 'Le placard brûle : permanence de la bibliothèque');
    assert.deepStrictEqual(mbzEvents[1].description, "plus d'infos sur : https://toulouse.demosphere.net/rv/34171");
    assert.deepStrictEqual(mbzEvents[1].onlineAddress, 'https://toulouse.demosphere.net/rv/34171');
    assert.deepStrictEqual(mbzEvents[1].status, 'CONFIRMED');
    assert.deepStrictEqual(mbzEvents[1].tags, []);
    assert.deepStrictEqual(mbzEvents[1].metadata, []);
    assert.deepStrictEqual(mbzEvents[1].draft, false);
    assert.deepStrictEqual(mbzEvents[1].uid, 'https://toulouse.demosphere.net/rv/34171');

    // For the third event the online address must be the URL from ICS
    assert.deepStrictEqual(mbzEvents[2].onlineAddress, 'https://wiki.openstreetmap.org/wiki/FR:Vienne_(Isère)')
    // The description must be the HTML from X-ALT-DESC 
    assert.equal(mbzEvents[2].description.startsWith(`<div class="description">
<p>Discussion entre contributeurs.trices viennois.es du projet`), true)
    assert.strictEqual(mbzEvents[2].picture, null)
    
    // \n must be replaced with </br> in description
    assert.strictEqual(mbzEvents[3].description.startsWith("Piano Chandelles à La Grande École 🎹🕯️</br></br>"), true)
    
    // Parse description with ALTREP param with text/html and verify that it is correctly decoded
    assert.strictEqual(mbzEvents[4].description, `Dans le cadre de la Vélorution "A l'Assaut du Gier"<br>Tout public dès 7ans<br>Réservation obligatoire (fanette.bigot@laposte.net)`)

    for (const e of eventList) {
        // Verify logger.info called for each event with the event uid and automation id
        assert(mockLogger.info.mock.calls.some(call => call.arguments[0].includes(e.uid) && call.arguments[1] === automation.id));
        // Verify scraper is not called for events (they are not completed in this function anymore)
        if (e.url) {     
            const url = e.url.val || e.url;
            assert.strictEqual(mockScrapWeb.mock.calls.length, 0);
        }
    }

    // Event 5 should trigger image loading with the prop IMAGE and not ATTACH
    assert(mockConvertUrlToBase64.mock.calls.some(call => call.arguments[0] == 'http://pommesdelune.fr/media/906525fc-ccb5-4c30-83f7-f0f5b5d4a76b.jpg'))
    assert(!mockConvertUrlToBase64.mock.calls.some(call => call.arguments[0] == 'https://attachdomain.com/image.png'))
});

test('saveNewOrModifiedEvent', async () => {
    
    afterEach(() => { 
        mockLogger.info.mock.resetCalls()
        mockLogger.error.mock.resetCalls()
        mockLogger.warning.mock.resetCalls()
        mockLogger.success.mock.resetCalls()
        mockRefreshOnExpired.mock.resetCalls()
        mockUpdateImportedEvent.mock.resetCalls()
    })

    it('handles when mobilizon cannot save the event', async () => {

        mockRefreshOnExpired.mock.mockImplementationOnce(async () => {
            throw new BadRequestError({}, {"data":{"updateEvent":null},"errors":[{"code":"validation","message":["devrait être au plus de 200 caractères"],"path":["updateEvent"],"field":"title","locations":[{"line":2,"column":3}],"status_code":422}]})
        })

        const event = { uid: 'event-uid', title: 'Test Event' };
        await saveNewOrModifiedEvent(event, mockAutomation);
        
        assert.strictEqual(mockLogger.error.mock.calls.length, 1, 'Expected logger.error to be called once');
        assert.deepStrictEqual(
            mockLogger.error.mock.calls[0].arguments,
            [
                'Could not create event event-uid on Mobilizon server : BadRequestError : Bad request body : [{"code":"validation","message":["devrait être au plus de 200 caractères"],"path":["updateEvent"],"field":"title","locations":[{"line":2,"column":3}],"status_code":422}].',
                1
            ],
            'Expected logger.error to be called with correct arguments'
        );
    })

    it('handles created event', async () => {
        
        mockRefreshOnExpired.mock.mockImplementationOnce(async () => ({
            uuid: 'uuid',
            id: 42,
        }))

        const event = { uid: 'event-uid', title: 'Test Event' };
        await saveNewOrModifiedEvent(event, mockAutomation);

        assert.strictEqual(mockLogger.success.mock.calls.length, 1, 'Expected logger.success to be called once');
        assert.deepStrictEqual(
            mockLogger.success.mock.calls[0].arguments,
            [`Event event-uid has been saved with UUID uuid.`, 1],
            'Expected logger.success to be called with correct arguments'
        );            
        assert.strictEqual(mockLogger.info.mock.calls.length, 1, 'Expected logger.info to have been called once');
        assert.deepStrictEqual(
            mockLogger.info.mock.calls[0].arguments,
            [`Event event-uid is new.`, 1],
            'Expected logger.info to be called with correct arguments'
        );
        assert.strictEqual(mockRefreshOnExpired.mock.calls.length, 1, 'Expected refreshOnExpired to be called once');
        assert.strictEqual(mockCreateImportedEvent.mock.calls.length, 1, 'Expected create to be called once');
        assert.deepStrictEqual(
            mockCreateImportedEvent.mock.calls[0].arguments,
            [
                {
                    uid: 'event-uid',
                    mbzId: 42,
                    mbzUid: 'uuid',
                    hash: 'mocked_hash',
                    title: 'Test Event',
                    automationId: 1
                }
            ],
            'Expected create to be called with correct arguments'
        ); 
    })

    it('handles modified event', async () => {

        const alreadyExistingEvent = {
            hash: 'mocked_hash_modified',
            mbzId: 42,
            uid: 'event-uid'
        }

        mockImportedEventAlreadyExists.mock.mockImplementationOnce(async () => alreadyExistingEvent)

        mockRefreshOnExpired.mock.mockImplementationOnce(async () => ({
            uuid: 'uuid',
        }))

        const event = { uid: 'event-uid', title: 'Test Event' };
        await saveNewOrModifiedEvent(event, mockAutomation);

        assert.strictEqual(mockLogger.success.mock.calls.length, 1, 'Expected logger.success to be called once');
        assert.deepStrictEqual(
            mockLogger.success.mock.calls[0].arguments,
            [`Event event-uid has been saved with UUID uuid.`, 1],
            'Expected logger.success to be called with correct arguments'
        );        
        assert.strictEqual(mockLogger.info.mock.calls.length, 1, 'Expected logger.info to be called once');
        assert.deepStrictEqual(
            mockLogger.info.mock.calls[0].arguments,
            [`Event event-uid has been modified.`, 1],
            'Expected logger.info to be called with correct arguments'
        );
        assert.strictEqual(mockRefreshOnExpired.mock.calls.length, 1, 'Expected refreshOnExpired to be called once');
        assert.strictEqual(mockUpdateImportedEvent.mock.calls.length, 1, 'Expected update to be called once');
        assert.deepStrictEqual(
            mockUpdateImportedEvent.mock.calls[0].arguments,
            [
                alreadyExistingEvent,
                {
                    hash: 'mocked_hash',
                    title: 'Test Event',
                }
            ],
            'Expected update to be called with correct arguments'
        );
    });

    it('handles unmodified event', async () => {

        mockImportedEventAlreadyExists.mock.mockImplementationOnce(async () => ({
            hash: 'mocked_hash',
            mbzId: 42,
            uid: 'event-uid'
        }))

        // Dynamically import the function under test
        const event = { uid: 'event-uid-2', title: 'Test Event' };
        await saveNewOrModifiedEvent(event, mockAutomation);

        assert.strictEqual(mockLogger.info.mock.calls.length, 1, 'Expected logger.info to be called once');
        assert.deepStrictEqual(
            mockLogger.info.mock.calls[0].arguments,
            [`Event event-uid-2 has not been modified.`, 1],
            'Expected logger.info to be called with correct arguments'
        )
    })
})

test('convertEventModelToMbzEvent sets all properties correctly', async () => {
    const { convertEventModelToMbzEvent } = await import('../middlewares/automation.mjs');
    const fakeModelEvent = {
        metas: {
            title: 'Test Event',
            description: 'This is a test event.',
            startTimestamp: 1700000000,
            endTimestamp: 1700007200,
            url: 'https://example.com/event',
            physicalAddress: {
                description: '123 Test St',
                street: 'Test St',
                locality: 'Testville',
                postalCode: '12345',
                country: 'Testland',
                geom: '1.23;4.56'
            },
            ticketsUrl: 'https://example.com/tickets/global',
            offers: [
                {
                    url: 'https://example.com/tickets',
                    name: 'General Admission'
                }, {
                    url: 'https://example.com/tickets2',
                    name: 'Personal Admission'
                },
            ],
            hosts: [
                { name: 'Host One', url: 'https://hostone.com' },
                { name: 'Host Two', url: null }
            ]
        },
        images: [
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA' // fake base64
        ]
    };
    const fakeAutomation = { id: 1 };
    let event = await convertEventModelToMbzEvent(fakeModelEvent, fakeAutomation);
    
    assert.strictEqual(event.title, 'Test Event');
    assert.ok(event.description.includes('This is a test event.'));
    assert.ok(event.description.includes('➡️​'));
    assert.strictEqual(event.beginsOn, new Date(fakeModelEvent.metas.startTimestamp * 1000).toJSON());
    assert.strictEqual(event.endsOn, new Date(fakeModelEvent.metas.endTimestamp * 1000).toJSON());
    assert.strictEqual(event.onlineAddress, 'https://example.com/event');
    assert.deepStrictEqual(event.physicalAddress, fakeModelEvent.metas.physicalAddress);
    assert.strictEqual(event.metadata.length, 2);
    assert.strictEqual(event.metadata[0].key, 'mz:ticket:external_url');
    assert.strictEqual(event.metadata[0].value, 'https://example.com/tickets');
    assert.strictEqual(event.metadata[0].title, 'General Admission');
    assert.strictEqual(event.metadata[0].type, 'STRING');
    assert.strictEqual(event.metadata[1].key, 'mz:ticket:external_url');
    assert.strictEqual(event.metadata[1].value, 'https://example.com/tickets2');
    assert.strictEqual(event.metadata[1].title, 'Personal Admission');
    assert.strictEqual(event.metadata[1].type, 'STRING');    
    assert.strictEqual(event.draft, false);
    assert.strictEqual(event.uid, 'https://example.com/event');
    assert.deepStrictEqual(event.options, {
        showRemainingAttendeeCapacity: false,
        hideNumberOfParticipants: true
    });
    assert.ok(event.picture);
    assert.deepStrictEqual(event.picture.media, {
      name: 'event_banner.jpg',
      alt: 'Event banner',
      file: 'mockbase64'
    })        
    assert.strictEqual(event.picture.media.alt, 'Event banner');

    fakeModelEvent.metas.offers = [];
    event = await convertEventModelToMbzEvent(fakeModelEvent, fakeAutomation);   
    assert.strictEqual(event.metadata.length, 1)
    assert.strictEqual(event.metadata[0].key, 'mz:ticket:external_url');
    assert.strictEqual(event.metadata[0].value, 'https://example.com/tickets/global');
    assert.strictEqual(event.metadata[0].title, undefined);
    assert.strictEqual(event.metadata[0].type, 'STRING');    
});

test('executeIcsAutomation', async () => {
    
    // This function is only called on base64 images returned by the web scrapper
    mockConvertBase64DataUrlToBase64.mock.resetCalls()
    mockConvertBase64DataUrlToBase64.mock.mockImplementation(() => ({ base64: 'mockbase64_2', extension: 'jpg', type: 'image/jpg' }))

    // Fake event returned by the web scrapper with an image url
    const mockEventModel = {
        metas: { ...getEventModel() },
        images: ['https://from_web_scrapper.jpg'],
    }
    mockScrapWeb.mock.resetCalls()
    mockScrapWeb.mock.mockImplementation(async (url) => mockEventModel)
    
    const { executeIcsAutomation } = await import('../middlewares/automation.mjs')
    const event1 = {
        type: 'VEVENT',
        summary: 'summary',
        description: 'description',
        start: new Date('2326-02-26T14:00:00.000Z'),
        end: new Date('2326-02-26T15:00:00.000Z'),
        url: null,
        uid: 'event-uid',
        status: 'CONFIRMED',
        categories: ['category1', 'category2'],
        location: 'location',
        geo: { lat: 1.23, lon: 4.56 },
        datetype: 'date-time',
        class: 'PUBLIC',
        image: 'https://example.com/image.jpg',
    }
    const event2 = { ...event1, uid: 'event-uid-2', type: 'OTHERVALUE' }
    const event3 = { ...event1, uid: 'event-uid-3', start: new Date('2024-02-26T14:00:00.000Z'), end: new Date('2024-02-26T15:00:00.000Z') }
    const event4 = { ...event1, uid: 'event-uid-4', url: 'https://example.com/event' }
    mockScrapIcs.mock.mockImplementationOnce(async () => ([event1, event2, event3, event4]))
    mockRefreshOnExpired.mock.mockImplementation(async () => ({ uuid: 'uuid', id: 42 }))
    const automation = {
        id: 'test-automation',
        url: 'https://example.com/calendar.ics',
        getAuthorization: async () => ({ getApplication: async () => ({}) }),
    }

    const results = await executeIcsAutomation(automation)

    // We expect 2 events to be processed and saved (event1 and event4), while event2 should be ignored because it is not a VEVENT and event3 should be ignored because it is in the past
    assert.strictEqual(results.length, 2) 
    
    // We expect scrapWeb to be called only for event4 because event1 has no URL and is not passed to the web scrapper, while event2 is not a VEVENT and event3 is in the past so they are both ignored before calling the web scrapper
    assert.strictEqual(mockScrapWeb.mock.calls.length, 1, 'We expect scrapWeb to be called for event4')

    assert.strictEqual(mockConvertBase64DataUrlToBase64.mock.calls.length, 1, 'We expect convertBase64DataUrlToBase64 to be called once for the image returned by the web scrapper for event4')
})

test('executeAutomations', async () => {

    const { executeAutomations } = await import('../middlewares/automation.mjs')
    const event1 = {
        type: 'VEVENT',
        summary: 'summary',
        description: 'description',
        start: new Date('2326-02-26T14:00:00.000Z'),
        end: new Date('2326-02-26T15:00:00.000Z'),
        url: null,
        uid: 'event-uid',
        status: 'CONFIRMED',
        categories: ['category1', 'category2'],
        location: 'location',
        geo: { lat: 1.23, lon: 4.56 },
        datetype: 'date-time',
        class: 'PUBLIC',
        image: 'https://example.com/image.jpg',
    }

    mockScrapIcs.mock.mockImplementationOnce(async () => ([event1]))

    const r = await executeAutomations(null, null, null)

    // console.log(r)
})