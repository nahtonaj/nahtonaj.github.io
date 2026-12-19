module bleReconnect {
  var paired: bool
  var scalePoweredOn: bool
  var gattConnected: bool
  var driverConnected: bool
  var manualDisconnect: bool
  var watcherActive: bool
  var healthCheckActive: bool
  var liveWeightVisible: bool
  var appVisible: bool
  var disconnectCount: int

  action init = all {
    paired' = false,
    scalePoweredOn' = false,
    gattConnected' = false,
    driverConnected' = false,
    manualDisconnect' = false,
    watcherActive' = false,
    healthCheckActive' = false,
    liveWeightVisible' = false,
    appVisible' = true,
    disconnectCount' = 0,
  }

  action pairAndConnect: bool = all {
    not(driverConnected),
    paired' = true,
    scalePoweredOn' = true,
    gattConnected' = true,
    driverConnected' = true,
    manualDisconnect' = false,
    watcherActive' = false,
    healthCheckActive' = true,
    liveWeightVisible' = false,
    appVisible' = appVisible,
    disconnectCount' = disconnectCount,
  }

  action receiveSample: bool = all {
    driverConnected,
    gattConnected,
    liveWeightVisible' = true,
    paired' = paired,
    scalePoweredOn' = scalePoweredOn,
    gattConnected' = gattConnected,
    driverConnected' = driverConnected,
    manualDisconnect' = manualDisconnect,
    watcherActive' = watcherActive,
    healthCheckActive' = healthCheckActive,
    appVisible' = appVisible,
    disconnectCount' = disconnectCount,
  }

  action autoShutoffWithEvent: bool = all {
    driverConnected,
    scalePoweredOn' = false,
    gattConnected' = false,
    driverConnected' = false,
    healthCheckActive' = false,
    liveWeightVisible' = false,
    watcherActive' = true,
    disconnectCount' = disconnectCount + 1,
    paired' = paired,
    manualDisconnect' = manualDisconnect,
    appVisible' = appVisible,
  }

  action autoShutoffSilent: bool = all {
    driverConnected,
    gattConnected,
    scalePoweredOn' = false,
    gattConnected' = false,
    driverConnected' = driverConnected,
    healthCheckActive' = healthCheckActive,
    liveWeightVisible' = liveWeightVisible,
    watcherActive' = watcherActive,
    paired' = paired,
    manualDisconnect' = manualDisconnect,
    appVisible' = appVisible,
    disconnectCount' = disconnectCount,
  }

  action healthCheckTick: bool = all {
    driverConnected,
    healthCheckActive,
    not(gattConnected),
    driverConnected' = false,
    healthCheckActive' = false,
    liveWeightVisible' = false,
    watcherActive' = not(manualDisconnect),
    disconnectCount' = disconnectCount + 1,
    paired' = paired,
    scalePoweredOn' = scalePoweredOn,
    gattConnected' = gattConnected,
    manualDisconnect' = manualDisconnect,
    appVisible' = appVisible,
  }

  action powerScaleOn: bool = all {
    not(scalePoweredOn),
    scalePoweredOn' = true,
    paired' = paired,
    gattConnected' = gattConnected,
    driverConnected' = driverConnected,
    manualDisconnect' = manualDisconnect,
    watcherActive' = watcherActive,
    healthCheckActive' = healthCheckActive,
    liveWeightVisible' = liveWeightVisible,
    appVisible' = appVisible,
    disconnectCount' = disconnectCount,
  }

  action reconnectRetry: bool = all {
    paired,
    not(driverConnected),
    not(manualDisconnect),
    watcherActive,
    appVisible,
    if (scalePoweredOn) all {
      gattConnected' = true,
      driverConnected' = true,
      watcherActive' = false,
      healthCheckActive' = true,
      liveWeightVisible' = false,
    } else all {
      gattConnected' = false,
      driverConnected' = false,
      watcherActive' = true,
      healthCheckActive' = false,
      liveWeightVisible' = false,
    },
    paired' = paired,
    scalePoweredOn' = scalePoweredOn,
    manualDisconnect' = manualDisconnect,
    appVisible' = appVisible,
    disconnectCount' = disconnectCount,
  }

  action manualDisconnectAction: bool = all {
    paired,
    manualDisconnect' = true,
    gattConnected' = false,
    driverConnected' = false,
    watcherActive' = false,
    healthCheckActive' = false,
    liveWeightVisible' = false,
    paired' = paired,
    scalePoweredOn' = scalePoweredOn,
    appVisible' = appVisible,
    disconnectCount' = disconnectCount,
  }

  action toggleAppVisibility: bool = all {
    appVisible' = not(appVisible),
    paired' = paired,
    scalePoweredOn' = scalePoweredOn,
    gattConnected' = gattConnected,
    driverConnected' = driverConnected,
    manualDisconnect' = manualDisconnect,
    watcherActive' = watcherActive,
    healthCheckActive' = healthCheckActive,
    liveWeightVisible' = liveWeightVisible,
    disconnectCount' = disconnectCount,
  }

  action step = any {
    pairAndConnect,
    receiveSample,
    autoShutoffWithEvent,
    autoShutoffSilent,
    healthCheckTick,
    powerScaleOn,
    reconnectRetry,
    manualDisconnectAction,
    toggleAppVisibility,
  }

  val invNoStaleWeight: bool =
    not(driverConnected) implies not(liveWeightVisible)

  val invManualNeverWatches: bool =
    manualDisconnect implies (not(watcherActive) and not(driverConnected))

  val invConnectedStateConsistent: bool =
    driverConnected implies (healthCheckActive and not(watcherActive) and paired)

  val invShutoffKeepsWatcher: bool =
    (paired and not(driverConnected) and not(manualDisconnect)) implies watcherActive

  val allInvariants: bool = and {
    invNoStaleWeight,
    invManualNeverWatches,
    invConnectedStateConsistent,
    invShutoffKeepsWatcher,
  }

  run autoShutoffRetryWhileOffThenReconnectTest =
    init
      .then(pairAndConnect)
      .then(receiveSample)
      .then(autoShutoffWithEvent)
      .then(reconnectRetry)
      .then(powerScaleOn)
      .then(reconnectRetry)
      .expect(
        driverConnected and
        not(watcherActive) and
        healthCheckActive and
        not(liveWeightVisible) and
        disconnectCount == 1
      )

  run silentShutoffHealthCheckReconnectTest =
    init
      .then(pairAndConnect)
      .then(receiveSample)
      .then(autoShutoffSilent)
      .then(healthCheckTick)
      .then(powerScaleOn)
      .then(reconnectRetry)
      .expect(driverConnected and disconnectCount == 1)

  run manualDisconnectSuppressesReconnectTest =
    init
      .then(pairAndConnect)
      .then(manualDisconnectAction)
      .expect(not(watcherActive) and not(driverConnected) and not(liveWeightVisible))
}
