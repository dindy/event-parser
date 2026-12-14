import { getJsonPath, getFirstJsonPath } from '../utils/json-parser.mjs';

const parse = async (page, metas) => {
    
    const scripts = await page.$$eval('script', scripts => scripts
        .filter(script => script.type === "application/json")
        .map(script => script.textContent)
    );     
    
    for (const scriptContent of scripts) {
        try {
            const json = JSON.parse(scriptContent)

            let edges = getJsonPath('$..pageItems.edges', json)

            if (edges && edges.length > 0) {

                const events = edges[0] || []

                for (const event of events) {
    
                    if (event.node?.node?.__typename !== 'Event') continue
    
                    let url = event.node?.node?.url
                    const id = event.node?.id
                    // Try to extract the right URL for child events (ID of the parent event / ID of the child event). Otherwise when the id is kept as a parameter in the URL the page is redirected to the next event occurence.
                    try {
                        const urlObject = new URL(url)
                        if (urlObject.searchParams.has('event_time_id')) { 
                            url = urlObject.origin + urlObject.pathname + urlObject.searchParams.get('event_time_id')
                        }
                    } catch (error) {
                        // Do nothing, just keep the original URL
                    }
                    const startTimestamp = event.node?.actions_renderer?.event?.start_timestamp
                    const isPast = startTimestamp ?
                        startTimestamp * 1000 < (new Date()).getTime()
                        : null
                    if (url) {
                        metas.push({id, url, isPast})
                    }
                }

            } else {

                edges = getJsonPath('$..upcoming_events.edges', json)
                
                if (!edges || !edges[0]) continue
                
                for (const edge of edges[0]) { 

                    const event = edge.node
                    const isPast = event.is_past
                    const url = event.eventUrl
                    const id = event.id

                    if (url) {
                        metas.push({id, url, isPast})
                    }
                }

            }
            
        } catch (error) {
            console.log('Erreur parsing JSON : ', error)
            throw error
        }
    }

    return metas
}

export default { parse };