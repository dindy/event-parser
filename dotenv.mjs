const isDocker = process.env.IS_DOCKER || false

if (!isDocker) {
    const env = process.env.NODE_ENV || 'prod'
    try {
        process.loadEnvFile(`.env.${env}`)
    } catch (e) {
        if (e.code !== 'ENOENT') throw e
    }
}
