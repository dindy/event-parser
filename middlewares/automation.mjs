import ical from 'node-ical'
import crypto from 'node:crypto'
import InvalidJsonBody from './exceptions/InvalidJsonBody.mjs'
import InvalidJsonProperty from './exceptions/InvalidJsonProperty.mjs'
import UnknownAutomation from './exceptions/UnknownAutomation.mjs'
import InvalidRequest from './exceptions/InvalidRequest.mjs'
import MissingJsonProperty from './exceptions/MissingJsonProperty.mjs'
import {
    exists as automationExists,
    save as saveAutomation,
    listActive as listActiveAutomations,
    findAuthorized as findAuthorizedAutomations,
    findById as findAutomationById,
    destroy as destroyAutomation,
} from '../models/Automation.mjs'
import AutomationAlreadyExists from './exceptions/AutomationAlreadyExists.mjs'
import { refreshOnExpired, requestApi, getCurrentDate, getCurrentTimestamp } from './utils.mjs'
import { saveEvent, getIdentitiesAndGroups } from '../api/mobilizon.mjs'
import { convertUrlToBase64, convertBase64DataUrlToBase64, fetchImageValidator, isValidUrl } from '../libs/parsers/web-parsers/utils/utils.mjs'
import {
    alreadyExists as importedEventAlreadyExists,
    create as createImportedEvent,
    update as updateImportedEvent
} from '../models/ImportedEvent.mjs'
import logger from '../libs/AutomationLogger.mjs'
import { BadRequestError } from '../api/exceptions/BadRequestError.mjs'
import { scrap as scrapPage, execute as useScrapper } from '../libs/scrappers/page-scrapper/scrapper.mjs';
import { scrap as scrapICS } from '../libs/scrappers/ics-scrapper/scrapper.mjs';
import fbGroupEventsParser from '../libs/parsers/web-parsers/group-events/facebook-group-events-parser.mjs'
import fbEventParser from '../libs/parsers/web-parsers/event/facebook-event-parser.mjs'
import defaultEventParser from '../libs/parsers/web-parsers/event/default-event-parser.mjs'
import facebookEventParser from '../libs/parsers/web-parsers/event/facebook-event-parser.mjs'
import { getEventModel } from '../libs/parsers/web-parsers/models.mjs'
import { getLogsByAutomationId } from '../models/AutomationLog.mjs'

const { createHash } = crypto

export const createAutomation = async (req, res, next) => {

    if (!req.body) throw new InvalidJsonBody

    const url = req.body.url
    if (!url) throw new InvalidJsonProperty('url', url)    

    const type = req.body.type
    if (!type) throw new InvalidJsonProperty('type', type)    

    if (!req.body.hasOwnProperty('personId')) throw new MissingJsonProperty('personId')
    if (!req.body.personId) throw new InvalidJsonProperty('personId', req.body.personId)   
    const personId = req.body.personId
        
    if (!req.body.hasOwnProperty('groupId')) throw new MissingJsonProperty('groupId')
    const groupId = req.body.groupId
    
    // Check if the user has the authorization to publish
    await checkUserIsAuthorizedToPublishWith(req.user, res, personId, groupId)
    
    // To avoid duplicate automation : Find any automation with same attributedToId 
    // (user or group), url, type and within the same domain (application of the
    // current user's authorization)
    const actorCriteria = {
        [groupId ? 'attributedToId' : 'organizerActorId']: groupId || personId
    }
    if (await automationExists(req.user.authId, {    
        url,
        type,
        ...actorCriteria        
    })) {
        throw new AutomationAlreadyExists
    }
    
    // If no result we can safely create the automation
    const automation = await saveAutomation({
        authorizationId: req.user.authId,
        url,
        type,
        attributedToId: groupId,
        organizerActorId: personId
    })

    res.json(automation)
}

export const convertEventModelToMbzEvent = async (modelEvent, automation) =>
{   
    try {

        // Update some events properties to match the mobilizon API
        const mbzEvent = {
            title: modelEvent.metas.title,
            description: modelEvent.metas.description ?
                modelEvent.metas.description.replaceAll('\n', '</br>') :
                "",
            beginsOn: (new Date(modelEvent.metas.startTimestamp * 1000)).toJSON(),
            endsOn: modelEvent.metas.endTimestamp ?
                (new Date(modelEvent.metas.endTimestamp * 1000)).toJSON() :
                null,
            onlineAddress: modelEvent.metas.url,
            /** @TODO : Implement status */
            // status: icsEvent.status || 'CONFIRMED',
            // organizer: icsEvent.organizer || null,
            // tags: icsEvent.categories || [],
            physicalAddress: modelEvent.metas.physicalAddress,
            metadata: [],
            draft: false,
            uid: modelEvent.metas.url
        }            
        
        if (mbzEvent.endsOn && mbzEvent.endsOn <= mbzEvent.beginsOn) {
            mbzEvent.endsOn = null
        }

        mbzEvent.options = {
            showRemainingAttendeeCapacity: false,
            hideNumberOfParticipants: true,                
            // hideOrganizerWhenGroupEvent: false,
        }

        // Offers have priority over ticketsUrl as they are more precise 
        // and can contain several offers with different URLs, 
        // while ticketsUrl is global for the event
        if (modelEvent.metas.offers.length > 0) {
            modelEvent.metas.offers.forEach((offer, index) => {
                mbzEvent.metadata.push({
                    key: 'mz:ticket:external_url',
                    value: offer.url,
                    title: offer.name || null,
                    type: 'STRING'
                })
            })
        } else if (modelEvent.metas.ticketsUrl) {
            mbzEvent.metadata = [{
                key: 'mz:ticket:external_url',
                type: 'STRING',
                value: modelEvent.metas.ticketsUrl
            }]
        }
    
        const hosts = modelEvent.metas.hosts
        const getLinkOrJustName = ({name, url}) => url ? `<a href="${url}">${name}</a>` : name
        if (hosts && hosts.length > 0) {
            if (hosts.length == 1) {
                mbzEvent.description += `<br><p>➡️​ ${getLinkOrJustName(hosts[0])}</p>`
            } else {
                mbzEvent.description += `<br><p>➡️​ : <ul>`
                hosts.forEach((host) => {
                    mbzEvent.description += `<li>${getLinkOrJustName(host)}</li>`
                })
                mbzEvent.description += `</ul></p>`
            }
        }    
    
        if (modelEvent.images && modelEvent.images.length > 0) {
            try {
                const pictureObject = convertBase64DataUrlToBase64(modelEvent.images[0])
                mbzEvent.picture = {
                    media: {
                        name: 'event_banner' + '.' + pictureObject.extension,
                        alt: 'Event banner',
                        file: pictureObject.base64
                    }
                }                
            } catch (error) {
                logger.error(`Error converting image for event ${mbzEvent.uid} : ${error.name} : ${error.message}.`, automation.id)
            }
        }    
    
        return mbzEvent

    } catch (error) {
        await logger.error(`Error parsing event ${mbzEvent.uid} : ${error.name} : ${error.message}.`, automation.id)
    }
}

/**
 * Execute a Facebook group events automation : scrap the group events page and load each group's events within the same browser context, then save them on Mobilizon
 */
const executeFacebookAutomation = async automation => {

    return await useScrapper(automation.url, async (page, data) => { 
        
        const timeout = 30_000
        let fbGroupEventsToLoad = []
        let fbGroupEventsParsed = []
        let fbGroupEventsSavedPromises = []

        try {
            await page.goto(automation.url, { waitUntil: 'load', timeout })
            
            fbGroupEventsToLoad = await fbGroupEventsParser.parse(page, [])

            if (fbGroupEventsToLoad.length > 0) {
                fbGroupEventsToLoad.forEach(async event => await logger.info(`Facebook event found : ${event.url}.`, automation.id))
            } else {
                await logger.info(`No Facebook event found.`, automation.id)
            }

        } catch (error) {
            await logger.error(`Error fetching facebook group events : ${error.name} : ${error.message}.`, automation.id)
            throw error
        }
        
        for (const eventLoaded of fbGroupEventsToLoad) {
            try {
                if (eventLoaded.isPast) continue
                await page.goto(eventLoaded.url, { waitUntil: 'load', timeout })
                const eventData = await fbEventParser.parse(page, getEventModel())
                fbGroupEventsParsed.push(eventData)
            } catch (error) {
                await logger.error(`Error fetching facebook event at ${eventLoaded.url}: ${error.name} : ${error.message}.`, automation.id)
            }
        }
        
        for (const eventParsed of fbGroupEventsParsed) { 
            const mbzEvent = await convertEventModelToMbzEvent(eventParsed, automation)
            fbGroupEventsSavedPromises.push(saveNewOrModifiedEvent(mbzEvent, automation))
        }

        await page.close()

        return fbGroupEventsSavedPromises
    })
}

const downloadPicture = async url => {
    const parsedImage = await convertUrlToBase64(url)
    if (!parsedImage || !parsedImage.type.startsWith('image')) return null
    return {
        media: {
            name: 'event_banner' + '.' + parsedImage.extension,
            alt: 'Event banner',
            file: parsedImage.base64
        }
    }
}

export const saveNewOrModifiedEvent = async (event, automation) => {
    
    /** @TODO : refresh token here to avoid refresh on each request */
    const authorization = await automation.getAuthorization()
    const application = await authorization.getApplication()
    const eventStr = JSON.stringify(event)
    const hash = createHash('sha256').update(eventStr).digest('hex')

    const alreadyExistingEvent = await importedEventAlreadyExists(automation.id, event.uid)
    
    if (alreadyExistingEvent)
    {            
        if (alreadyExistingEvent.hash === hash) {
            await logger.info(`Event ${event.uid} has not been modified.`, automation.id);
            return 'Not modified'
        }
        await logger.info(`Event ${event.uid} has been modified.`, automation.id);
        event.id = alreadyExistingEvent.mbzId
    }
    else
    {
        await logger.info(`Event ${event.uid} is new.`, automation.id);
    }

    if (event.pictureSource) {
        try {
            event.picture = await downloadPicture(event.pictureSource.url)
        } catch (error) {
            await logger.warning(`Could not fetch image ${event.pictureSource.url} : ${error.name} : ${error.message}.`, automation.id)
        }
        delete event.pictureSource
    }
    
    const savedMbzEvent = await saveEventOnMobilizon(event, application, authorization, automation)

    if (!savedMbzEvent) return 'Error saving event on Mobilizon'
    
    try {
        if (alreadyExistingEvent) {
            await updateImportedEvent(alreadyExistingEvent, { hash, title: event.title })
        } else {
            await createImportedEvent({
                automationId: automation.id,
                uid: event.uid,
                mbzUid: savedMbzEvent.uuid,
                mbzId: savedMbzEvent.id,
                hash,
                title: event.title
            })
        } 
    } catch (error) {
        await logger.error(`Could not ${alreadyExistingEvent ? 'update' : 'create'} imported event for event ${event.uid} : ${error.name} : ${error.message}.`, automation.id)
        return 'Error saving event in database'
    }

    await logger.success(`Event ${event.uid} has been saved with UUID ${savedMbzEvent.uuid}.`, automation.id);

    return 'success'
}

const saveEventOnMobilizon = async (event, application, authorization, automation) =>
{ 
    try {
        return await refreshOnExpired(
            saveEvent,
            application.domain,
            authorization.accessToken,
            authorization.id,
            null,
            {
                ...event,
                attributedToId: automation.attributedToId,
                organizerActorId: automation.organizerActorId,
            }
        )
    } catch (error) { 
        
        let mbzErrorText = null

        if (error instanceof BadRequestError && error.body?.errors?.length > 0) {
            mbzErrorText = JSON.stringify(error.body.errors)
        }
        
        await logger.error(`Could not ${event.id ? 'update' : 'create'} event ${event.uid} on Mobilizon server : ${error.name} : ${error.message}${mbzErrorText ? ` : ${mbzErrorText}` : ``}.`, automation.id) 
    }

    return null
}

const mergeIcsEventAndWebEvent = (icsEvent, webEvent) =>
{
    const mergedEvent = icsEvent

    // If beginsOn is set we are pretty sure we have parsed an event
    // and data are reliable
    if (webEvent.beginsOn)
    {   
        // Keep ics name if defined
        if (!mergedEvent.title && webEvent.title) {
            mergedEvent.title = webEvent.title
        }
        // Keep longest description
        if (webEvent.description) {
            if (!mergedEvent.description || (webEvent.description.length > mergedEvent.description.length)) {
                mergedEvent.description = webEvent.description
            }
        }
        // Keep physical address from web if defined
        if (webEvent.physicalAddress.description) {
            mergedEvent.physicalAddress.description = webEvent.physicalAddress.description
        }
        if (webEvent.physicalAddress.geom) {
            mergedEvent.physicalAddress.geom = webEvent.physicalAddress.geom
        }
        if (webEvent.physicalAddress.locality) {
            mergedEvent.physicalAddress.locality = webEvent.physicalAddress.locality
        }
        if (webEvent.physicalAddress.postalCode) {
            mergedEvent.physicalAddress.postalCode = webEvent.physicalAddress.postalCode
        }
        if (webEvent.physicalAddress.street) {
            mergedEvent.physicalAddress.street = webEvent.physicalAddress.street
        }
        if (webEvent.physicalAddress.country) {
            mergedEvent.physicalAddress.country = webEvent.physicalAddress.country
        }
        
        /** @TODO : Keep ics ticketsUrl if X-TICKETS-URL is implemented */
        mergedEvent.ticketsUrl = webEvent.ticketsUrl

        mergedEvent.metadata = webEvent.metadata
    }

    // In any case keep add web picture if ics event does not have one
    if (!mergedEvent.picture && !mergedEvent.pictureSource && webEvent.picture) {
        mergedEvent.picture = webEvent.picture
    }

    return mergedEvent
}

export const getEventParserForUrl = url => { 
    if (url.includes('facebook.com') && url.includes('/events/')) {
        return facebookEventParser
    } else {    
        return defaultEventParser
    }
}

export const completeIcsEventFromWeb = async (eventUrl, mbzEventFromIcs, automation) => {

    await logger.info(`Fetch more data about ics event ${mbzEventFromIcs.uid} from ${eventUrl}`, automation.id)

    try {
        const eventModelFromWeb = await scrapPage(eventUrl, getEventParserForUrl(eventUrl), getEventModel())
        const mbzEventFromWeb = await convertEventModelToMbzEvent(eventModelFromWeb, automation)
        if (mbzEventFromWeb) {
            mbzEventFromIcs = mergeIcsEventAndWebEvent(mbzEventFromIcs, mbzEventFromWeb)
        }
        return mbzEventFromIcs
    } catch (error) {
        await logger.warning(`Could not retrieve more data about ics event ${mbzEventFromIcs.uid} from ${eventUrl} : ${error.name} : ${error.message}`, automation.id)
        return mbzEventFromIcs
    }
}

export const parseIcsEvent = async (icsEvent, automation) => {
    
    try {
        if (icsEvent.type !== 'VEVENT') return null
        if (!icsEvent.summary || icsEvent.summary === "") return null
        
        await logger.info(`Found event ${icsEvent.uid}.`, automation.id)
        
        let description = ''
        if (icsEvent.description) { 
            // Supports ALTREP with text/html
            if (icsEvent.description.params?.ALTREP?.startsWith('data:text/html,')) {
                description = decodeURIComponent(icsEvent.description.params.ALTREP.replace('data:text/html,', ''))
            // If unknown param, try to use val as text description
            } else if (icsEvent.description.val) {
                description = icsEvent.description.val.replaceAll('\n', '</br>')
            // Else use description as text
            } else {
                description = icsEvent.description.replaceAll('\n', '</br>')
            }
        }
    
        const mbzEvent = {
            title: icsEvent.summary,
            description,
            beginsOn: icsEvent.start,
            endsOn: icsEvent.end || null,
            status: icsEvent.status || 'CONFIRMED',
            // organizer: icsEvent.organizer || null,
            tags: icsEvent.categories || [],
            physicalAddress: {
                description: icsEvent.location || '',
                street: null,
                locality: null,
                postalCode: null,
                country: null,
                geom: icsEvent.geo && icsEvent.geo.lat != 0 && icsEvent.geo.lon != 0
                    ? `${icsEvent.geo.lon};${icsEvent.geo.lat}`
                    : null,
            },
            metadata: [],
            draft: false,
            options: {
                showStartTime: icsEvent.datetype == 'date-time',
                showEndTime: icsEvent.datetype == 'date-time',
                showRemainingAttendeeCapacity: false,
                hideNumberOfParticipants: true,             
                // hideOrganizerWhenGroupEvent: false,
            },
            uid: icsEvent.uid
        }

        // try to get a HTML description        
        if (icsEvent['ALT-DESC']?.params?.FMTTYPE === 'text/html'
        ) {
            mbzEvent.description = icsEvent['ALT-DESC'].val || mbzEvent.description
        }

        // Try to get URL from ICS
        const url = icsEvent.url?.val || icsEvent.url
        if (url)
        {
            // Whatever the type of the URL we check that it is valid
            if (isValidUrl(url)) {
                mbzEvent.onlineAddress = url
            } else {
                await logger.warning(`Invalid URL found in event ${icsEvent.uid} : ${url}.`, automation.id)
            }
        }
        
        // If no URL try to use UID as URL
        // if (!mbzEvent.onlineAddress) {
        //     mbzEvent.onlineAddress = icsEvent.uid ? `data:ics:uid:${icsEvent.uid}` : null
        // }

        if (mbzEvent.endsOn && mbzEvent.endsOn <= mbzEvent.beginsOn) {
            mbzEvent.endsOn = null
        }

        // See https://www.rfc-editor.org/rfc/rfc5545#section-3.8.1.3
        if (icsEvent.class && icsEvent.class.toUpperCase() !== 'PUBLIC') { 
            mbzEvent.visibility = 'UNLISTED'
        }

        mbzEvent.picture = null

        const imageProp = icsEvent.image ? 'image' : 'attach'

        /** @TODO : Handle binary data images */
        // If there is a value that is a url and type is image or not specified
        const val = icsEvent[imageProp]?.val || icsEvent[imageProp]
        const type = icsEvent[imageProp]?.params?.FMTTYPE
        if (
            val
            && isValidUrl(val)
            && ((type && type.startsWith('image')) || (!type))
        ) {
            try {
                // If the server gives a validator (ETag...), only remember it and download the image
                // later if the event is new or modified.
                const validator = await fetchImageValidator(val)
                if (validator) {
                    mbzEvent.pictureSource = { url: val, validator }
                } else {
                    mbzEvent.picture = await downloadPicture(val)
                }
            } catch(error) {
                await logger.warning(`Could not fetch image ${val} : ${error.name} : ${error.message}.`, automation.id)
            }
        }

        return mbzEvent

    } catch (error) {
        await logger.error(`Error parsing data : ${error.name} : ${error.message}.`, automation.id)
        return null
    }
}

export const executeIcsAutomation = async automation =>
{
    let scrappedIcsEvents = []
    
    await logger.info(`Fetching ICS feed.`, automation.id)

    // Fetch the ICS feed and parse it to get raw events data.
    try {
        scrappedIcsEvents = await scrapICS(automation.url)        
    } catch (error) {
        await logger.error(`Error fetching or parsing data : ${error.name} : ${error.message}.`, automation.id)
    }
    
    const isFuture = event => {
        const now = getCurrentTimestamp()
        return event.endsOn ?
            event.endsOn.getTime() >= now :
            event.beginsOn.getTime() >= now
    }

    // Get event data as an object
    const rawIcsEvents = Object.entries(scrappedIcsEvents).map(([_, event]) => event)

    // For each event, parse it to get a mbzEvent object, then keep only future events (or ongoing if endsOn is not defined)
    const parsedIcsFutureEvents = []
    for await (const event of parseIcsEventGenerator(rawIcsEvents, automation)) {
        
        if (event && isFuture(event)) {
            parsedIcsFutureEvents.push(event)
        }
    }
    
    // For each future event, if it has an online address, try to fetch more data about it from the web and merge it with the parsed ics data 
    const completedIcsEvents = []
    for await (const event of completeIcsEventFromWebGenerator(parsedIcsFutureEvents, automation)) {
        completedIcsEvents.push(event)
    }

    // Save each completed event on Mobilizon, either as a new event or as an update of an existing one if the uid is the same, then save the event in our database as imported for this automation
    const savePromises = []
    for await (const event of completedIcsEvents) {
        savePromises.push(saveNewOrModifiedEvent(event, automation))
    }

    // Return array of promises to be able to wait for all events to be saved before ending the automation execution
    return savePromises
}

const completeIcsEventFromWebGenerator = async function* (icsEvents, automation) {
    for (const icsEvent of icsEvents) {
        if (icsEvent.onlineAddress) {
            yield await completeIcsEventFromWeb(icsEvent.onlineAddress, icsEvent, automation)
        } else {
            yield icsEvent
        }
    }
}
    
export const parseIcsEventGenerator = async function* (icsEvents, automation)
{
    for (const icsEvent of icsEvents)
    {
        const now = getCurrentDate()
        const expandedIcsEvent = ical.expandRecurringEvent(icsEvent, {
            from: now,
            to: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000) // 30 days from now
        })

        // Yield original event and reccurring events if any. If the original event is within the expansion range, it will be included in the expandedIcsEvent array, even if there is no RRULE.
        if (expandedIcsEvent.length > 0) {

            for (const expandedEvent of expandedIcsEvent) {

                const mbzEvent = await parseIcsEvent({
                    ...expandedEvent.event,
                    ...expandedEvent,
                    uid: expandedEvent.event ? expandedEvent.event.uid + '-' + expandedEvent.start.getTime() : expandedEvent.uid // Unique uid for this occurrence of the recurring event
                }, automation)

                if (mbzEvent) {
                    yield mbzEvent
                    console.log(`Yielded recurring event ${mbzEvent.uid} - ${mbzEvent.title} - ${mbzEvent.beginsOn} from ICS feed.`)
                }
            }
    
        // If no expanded events (the original event is not in the expansion range), we still want to parse the original event and yield it.
        } else {

            const mbzEvent = await parseIcsEvent(icsEvent, automation)
        
            if (mbzEvent) {
                yield mbzEvent
                console.log(`Yielded unique event ${mbzEvent.uid} - ${mbzEvent.title} - ${mbzEvent.beginsOn} from ICS feed.`)
            }
        }
    }
}

const executeAutomation = async automation => {
    
    await logger.info('Launching automation.', automation.id)
    
    if (automation.type == 'ics') {
        return await executeIcsAutomation(automation)
    } else if (automation.type == 'fb') { 
        return executeFacebookAutomation(automation)
    }
} 

export const executeAutomations = async (req, res, next) => {

    const automations = await listActiveAutomations()
    const promises = automations.map(automation => executeAutomation(automation))
    
    Promise.allSettled(promises)
        .then((automations) => console.log(automations))
        .catch(e => console.log(e))
        .finally(() => res.end('Done !'))
}

// Check that the current user's authorization can publish for attributedToId :
// Either the id is the mbz user id either the user is member of the group (admin or moderator)
const checkUserIsAuthorizedToPublishWith = async (user, res, personId, groupId = null) =>
{   
    let isAllowedPerson = false
    let isAllowedGroup = false
    
    const data = await requestApi(
        getIdentitiesAndGroups,
        user,
        res
    )

    if (personId) {
        isAllowedPerson = data
            .actors
            .filter(actor => actor.id == personId)
            .length > 0
        
        if (!isAllowedPerson) throw new InvalidRequest(`You are not allowed to publish with this person.`) 
    }
    
    if (groupId) {
        isAllowedGroup = data
            .memberships
            .elements
            .filter(membership => (membership.role === "ADMINISTRATOR" || membership.role === 'MODERATOR') && membership.parent.id == groupId)
            .length > 0
        
        if (!isAllowedGroup) throw new InvalidRequest(`You are not allowed to publish with this group.`)   
    }
    
    return true
}

export const getAutomations = async (req, res, next) => 
{   
    const personId = req.query.person_id || null        
    const groupId = req.query.group_id || null
    if (!personId && !groupId) throw new InvalidRequest(`No personId or groupId found.`)
    
    await checkUserIsAuthorizedToPublishWith(req.user, res, personId, groupId)

    const actorCriteria = {
        [groupId ? 'attributedToId' : 'organizerActorId']: groupId || personId
    }
    if (!groupId) actorCriteria.attributedToId = null
    const automations = await findAuthorizedAutomations(req.user.authId, actorCriteria)

    const r = automations.map(automation => ({
        id: automation.id,
        attributedToId: automation.attributedToId, 
        organizerActorId: automation.organizerActorId, 
        url: automation.url, 
        type: automation.type, 
        active: automation.active, 
        createdAt: automation.createdAt, 
        updatedAt: automation.updatedAt
    })) 
    
    res.json(r)
}

const getAutomationIfAuthorized = async (user, res, automationId) =>
{    
    const automation = await findAutomationById(automationId)
 
    if (!automation) throw new UnknownAutomation
 
    if (!automation.attributedToId) {
        await checkUserIsAuthorizedToPublishWith(user, res, automation.organizerActorId)
    } else {
        await checkUserIsAuthorizedToPublishWith(user, res, null, automation.attributedToId)
    }

    return automation
}

export const getAutomationEvents = async (req, res, next) => 
{
    const automation = await getAutomationIfAuthorized(req.user, res, req.params.id)
    const importedEvents = await automation.getImportedEvents()
    res.json({data: importedEvents})
}

export const getAutomationLogs = async (req, res, next) => 
{
    const page = parseInt(req.query.page) || 1
    const pageSize = parseInt(req.query.page_size) || 250
    const automation = await getAutomationIfAuthorized(req.user, res, req.params.id)
    const logs = await getLogsByAutomationId(automation.id, page, pageSize)
    res.json({ data: logs.rows, total: logs.count, page, pageSize })
}

export const forceAutomation = async (req, res, next) => 
{
    const page = 1
    const pageSize = 250
    const automation = await getAutomationIfAuthorized(req.user, res, req.params.id)
    const promises = await executeAutomation(automation)
    await Promise.allSettled(promises)
    const logs = await getLogsByAutomationId(automation.id, page, pageSize)
    const importedEvents = await automation.getImportedEvents()
    res.json({
        events: { data: importedEvents },
        logs: { data: logs.rows, total: logs.count, page, pageSize }
    })
}

export const deleteAutomation = async (req, res, next) => { 
    const automation = await getAutomationIfAuthorized(req.user, res, req.params.id)
    await destroyAutomation(automation.id)
    res.json({})
}
