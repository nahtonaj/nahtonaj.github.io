module deltaEngine {
  type Rung = {
    direction: str,
    grams: int,
    fromG: int,
    toG: int,
    leg: int,
    initial: bool,
  }

  pure val MIN_DELTA = 2
  pure val ZERO_THRESHOLD = 3
  pure val WEIGHTS = Set(-200, 0, 50, 140, 200, 260, 300, 310, 320, 380, 510, 570, 580, 650)

  var mode: str
  var autoLockedMode: str
  var engineState: str
  var hasBaseline: bool
  var hasInitialPlacement: bool
  var hasTaredAnchor: bool
  var anchoredAfterReset: bool
  var tareLeg: int
  var baselineG: int
  var plateauG: int
  var preLiftG: int
  var hasDip: bool
  var dipFromG: int
  var dipTroughG: int
  var dipQualified: bool
  var rungs: List[Rung]

  pure def absVal(x: int): int = if (x < 0) -x else x

  pure def effectiveMode(m: str, locked: str): str =
    if (m == "auto" and locked != "none") locked else m

  action initWithMode(m: str): bool = all {
    mode' = m,
    autoLockedMode' = "none",
    engineState' = "IDLE",
    hasBaseline' = false,
    hasInitialPlacement' = false,
    hasTaredAnchor' = false,
    anchoredAfterReset' = false,
    tareLeg' = 0,
    baselineG' = 0,
    plateauG' = 0,
    preLiftG' = 0,
    hasDip' = false,
    dipFromG' = 0,
    dipTroughG' = 0,
    dipQualified' = false,
    rungs' = List(),
  }

  action init = {
    nondet m = oneOf(Set("auto", "additive", "inverse"))
    initWithMode(m)
  }

  action seedZeroBase: bool = all {
    not(hasBaseline),
    engineState != "DISCONNECTED",
    hasBaseline' = true,
    hasInitialPlacement' = false,
    hasTaredAnchor' = true,
    anchoredAfterReset' = false,
    tareLeg' = tareLeg,
    baselineG' = 0,
    plateauG' = 0,
    engineState' = "IDLE",
    mode' = mode,
    autoLockedMode' = autoLockedMode,
    preLiftG' = preLiftG,
    hasDip' = hasDip,
    dipFromG' = dipFromG,
    dipTroughG' = dipTroughG,
    dipQualified' = dipQualified,
    rungs' = rungs,
  }

  action captureBaseline(w: int): bool = all {
    not(hasBaseline),
    engineState != "DISCONNECTED",
    w >= 0,
    w <= ZERO_THRESHOLD or mode == "inverse",
    hasBaseline' = true,
    hasInitialPlacement' = false,
    hasTaredAnchor' = hasTaredAnchor,
    anchoredAfterReset' = false,
    tareLeg' = tareLeg,
    baselineG' = if (w <= ZERO_THRESHOLD) 0 else w,
    plateauG' = if (w <= ZERO_THRESHOLD) 0 else w,
    engineState' = "IDLE",
    hasDip' = false,
    dipFromG' = 0,
    dipTroughG' = 0,
    dipQualified' = false,
    mode' = mode,
    autoLockedMode' = autoLockedMode,
    preLiftG' = preLiftG,
    rungs' = rungs,
  }

  action tareScale: bool = all {
    engineState != "DISCONNECTED",
    engineState' = "IDLE",
    hasBaseline' = true,
    hasInitialPlacement' = false,
    hasTaredAnchor' = true,
    anchoredAfterReset' = false,
    baselineG' = 0,
    plateauG' = 0,
    preLiftG' = 0,
    autoLockedMode' = "none",
    hasDip' = false,
    dipFromG' = 0,
    dipTroughG' = 0,
    dipQualified' = false,
    mode' = mode,
    tareLeg' =
      if (rungs.length() == 1 and rungs[0].initial) tareLeg
      else if (rungs.length() > 0) tareLeg + 1
      else tareLeg,
    rungs' =
      if (rungs.length() == 1 and rungs[0].initial) List()
      else rungs,
  }

  action liftBowlOff: bool = all {
    effectiveMode(mode, autoLockedMode) != "inverse",
    hasBaseline,
    engineState == "IDLE",
    plateauG > 15,
    engineState' = "LIFT_SUSPENDED",
    preLiftG' = plateauG,
    hasDip' = false,
    dipFromG' = 0,
    dipTroughG' = 0,
    dipQualified' = false,
    mode' = mode,
    autoLockedMode' = autoLockedMode,
    hasBaseline' = hasBaseline,
    hasInitialPlacement' = hasInitialPlacement,
    hasTaredAnchor' = hasTaredAnchor,
    anchoredAfterReset' = anchoredAfterReset,
    tareLeg' = tareLeg,
    baselineG' = baselineG,
    plateauG' = plateauG,
    rungs' = rungs,
  }

  action recordDip(troughW: int, qualified: bool): bool = all {
    effectiveMode(mode, autoLockedMode) != "additive",
    hasBaseline,
    engineState == "IDLE",
    troughW >= -ZERO_THRESHOLD,
    not(anchoredAfterReset and troughW <= ZERO_THRESHOLD),
    troughW <= plateauG - MIN_DELTA,
    hasDip' = true,
    dipFromG' = plateauG,
    dipTroughG' = troughW,
    dipQualified' = qualified,
    mode' = mode,
    autoLockedMode' = autoLockedMode,
    engineState' = engineState,
    hasBaseline' = hasBaseline,
    hasInitialPlacement' = hasInitialPlacement,
    hasTaredAnchor' = hasTaredAnchor,
    anchoredAfterReset' = anchoredAfterReset,
    tareLeg' = tareLeg,
    baselineG' = baselineG,
    plateauG' = plateauG,
    preLiftG' = preLiftG,
    rungs' = rungs,
  }

  action settlePlateau(w: int): bool = all {
    if (engineState == "DISCONNECTED") all {
      val safeW = if (w < -ZERO_THRESHOLD) (if (hasBaseline) plateauG else 0) else w
      all {
        engineState' = "IDLE",
        plateauG' = safeW,
        hasBaseline' = true,
        hasInitialPlacement' = hasInitialPlacement,
        hasTaredAnchor' = hasTaredAnchor,
        anchoredAfterReset' = anchoredAfterReset,
        tareLeg' = tareLeg,
        baselineG' = if (hasBaseline) baselineG else safeW,
        hasDip' = false,
        dipFromG' = 0,
        dipTroughG' = 0,
        dipQualified' = false,
        preLiftG' = preLiftG,
        mode' = mode,
        autoLockedMode' = autoLockedMode,
        rungs' = rungs,
      }
    } else if (engineState == "LIFT_SUSPENDED") all {
      if (w <= ZERO_THRESHOLD) all {
        engineState' = "IDLE",
        plateauG' = 0,
        preLiftG' = 0,
        autoLockedMode' = autoLockedMode,
        hasInitialPlacement' = false,
        baselineG' = baselineG,
        rungs' = rungs,
      } else if (w - preLiftG >= MIN_DELTA) all {
        val addRung = { direction: "add", grams: w - preLiftG, fromG: preLiftG, toG: w, leg: tareLeg, initial: false }
        all {
          engineState' = "IDLE",
          plateauG' = w,
          preLiftG' = 0,
          autoLockedMode' = if (mode == "auto" and autoLockedMode == "none") "additive" else autoLockedMode,
          hasInitialPlacement' = false,
          baselineG' = baselineG,
          rungs' = rungs.append(addRung),
        }
      } else if (preLiftG - w >= MIN_DELTA and mode == "auto" and autoLockedMode == "none") all {
        val remRung = { direction: "remove", grams: preLiftG - w, fromG: preLiftG, toG: w, leg: tareLeg, initial: false }
        val baseList = if (hasInitialPlacement)
          rungs.select(r => not(r.initial and r.leg == tareLeg))
        else rungs
        all {
          engineState' = "IDLE",
          plateauG' = w,
          preLiftG' = 0,
          autoLockedMode' = "inverse",
          hasInitialPlacement' = false,
          baselineG' = if (hasInitialPlacement) preLiftG else baselineG,
          rungs' = baseList.append(remRung),
        }
      } else all {
        engineState' = "IDLE",
        plateauG' = w,
        preLiftG' = 0,
        autoLockedMode' = autoLockedMode,
        hasInitialPlacement' = hasInitialPlacement,
        baselineG' = baselineG,
        rungs' = rungs,
      },
      mode' = mode,
      hasBaseline' = hasBaseline,
      hasTaredAnchor' = hasTaredAnchor,
      anchoredAfterReset' = false,
      tareLeg' = tareLeg,
      hasDip' = false,
      dipFromG' = 0,
      dipTroughG' = 0,
      dipQualified' = false,
    } else if (not(hasBaseline)) all {
      if (w < -ZERO_THRESHOLD) all {
        engineState' = "IDLE",
        hasBaseline' = false,
        hasInitialPlacement' = false,
        hasTaredAnchor' = hasTaredAnchor,
        anchoredAfterReset' = false,
        tareLeg' = tareLeg,
        baselineG' = baselineG,
        plateauG' = plateauG,
        preLiftG' = preLiftG,
        hasDip' = false,
        dipFromG' = 0,
        dipTroughG' = 0,
        dipQualified' = false,
        mode' = mode,
        autoLockedMode' = autoLockedMode,
        rungs' = rungs,
      } else if (w <= ZERO_THRESHOLD or mode == "inverse") all {
        captureBaseline(w)
      } else all {
        val initRung = { direction: "add", grams: w, fromG: 0, toG: w, leg: tareLeg, initial: mode == "auto" }
        all {
          mode' = mode,
          autoLockedMode' = autoLockedMode,
          engineState' = "IDLE",
          hasBaseline' = true,
          hasInitialPlacement' = (mode == "auto"),
          hasTaredAnchor' = hasTaredAnchor,
          anchoredAfterReset' = false,
          tareLeg' = tareLeg,
          baselineG' = 0,
          plateauG' = w,
          preLiftG' = 0,
          hasDip' = false,
          dipFromG' = 0,
          dipTroughG' = 0,
          dipQualified' = false,
          rungs' = rungs.append(initRung),
        }
      }
    } else if (w < -ZERO_THRESHOLD) all {
      mode' = mode,
      autoLockedMode' = autoLockedMode,
      engineState' = "IDLE",
      hasBaseline' = hasBaseline,
      hasInitialPlacement' = hasInitialPlacement,
      hasTaredAnchor' = hasTaredAnchor,
      anchoredAfterReset' = anchoredAfterReset,
      tareLeg' = tareLeg,
      baselineG' = baselineG,
      plateauG' = plateauG,
      preLiftG' = preLiftG,
      hasDip' = false,
      dipFromG' = 0,
      dipTroughG' = 0,
      dipQualified' = false,
      rungs' = rungs,
    } else if (anchoredAfterReset and autoLockedMode == "none" and w <= ZERO_THRESHOLD) all {
      mode' = mode,
      autoLockedMode' = "none",
      engineState' = "IDLE",
      hasBaseline' = true,
      hasInitialPlacement' = false,
      hasTaredAnchor' = false,
      anchoredAfterReset' = false,
      tareLeg' = tareLeg,
      baselineG' = 0,
      plateauG' = 0,
      preLiftG' = 0,
      hasDip' = false,
      dipFromG' = 0,
      dipTroughG' = 0,
      dipQualified' = false,
      rungs' = rungs,
    } else {
      val effBefore = effectiveMode(mode, autoLockedMode)
      val rawDelta = w - plateauG
      if (absVal(rawDelta) < MIN_DELTA) all {
        if (hasDip and dipQualified and effBefore != "additive" and w >= dipTroughG + MIN_DELTA) all {
          val dipG = dipFromG - dipTroughG
          val remRung = { direction: "remove", grams: dipG, fromG: dipFromG, toG: w, leg: tareLeg, initial: false }
          val baseList = if (mode == "auto" and autoLockedMode == "none" and hasInitialPlacement)
            rungs.select(r => not(r.initial and r.leg == tareLeg))
          else rungs
          all {
            mode' = mode,
            autoLockedMode' = if (mode == "auto" and autoLockedMode == "none") "inverse" else autoLockedMode,
            engineState' = "IDLE",
            hasBaseline' = hasBaseline,
            hasInitialPlacement' = false,
            hasTaredAnchor' = hasTaredAnchor,
            anchoredAfterReset' = false,
            tareLeg' = tareLeg,
            baselineG' = if (mode == "auto" and autoLockedMode == "none" and hasInitialPlacement) dipFromG else baselineG,
            plateauG' = w,
            preLiftG' = preLiftG,
            hasDip' = false,
            dipFromG' = 0,
            dipTroughG' = 0,
            dipQualified' = false,
            rungs' = if (dipG >= MIN_DELTA) baseList.append(remRung) else rungs,
          }
        } else all {
          mode' = mode,
          autoLockedMode' = autoLockedMode,
          engineState' = "IDLE",
          hasBaseline' = hasBaseline,
          hasInitialPlacement' = hasInitialPlacement,
          hasTaredAnchor' = hasTaredAnchor,
          anchoredAfterReset' = anchoredAfterReset,
          tareLeg' = tareLeg,
          baselineG' = baselineG,
          plateauG' = plateauG,
          preLiftG' = preLiftG,
          hasDip' = false,
          dipFromG' = 0,
          dipTroughG' = 0,
          dipQualified' = false,
          rungs' = rungs,
        }
      } else if (plateauG <= ZERO_THRESHOLD and rawDelta >= MIN_DELTA and mode == "inverse") all {
        mode' = mode,
        autoLockedMode' = autoLockedMode,
        engineState' = "IDLE",
        hasBaseline' = true,
        hasInitialPlacement' = false,
        hasTaredAnchor' = hasTaredAnchor,
        anchoredAfterReset' = false,
        tareLeg' = tareLeg,
        baselineG' = w,
        plateauG' = w,
        preLiftG' = 0,
        hasDip' = false,
        dipFromG' = 0,
        dipTroughG' = 0,
        dipQualified' = false,
        rungs' = rungs,
      } else if (plateauG <= ZERO_THRESHOLD and rawDelta >= MIN_DELTA and mode == "auto" and autoLockedMode == "none" and not(hasTaredAnchor) and not(hasInitialPlacement)) all {
        val initRung = { direction: "add", grams: rawDelta, fromG: 0, toG: w, leg: tareLeg, initial: true }
        all {
          mode' = mode,
          autoLockedMode' = autoLockedMode,
          engineState' = "IDLE",
          hasBaseline' = true,
          hasInitialPlacement' = true,
          hasTaredAnchor' = hasTaredAnchor,
          anchoredAfterReset' = false,
          tareLeg' = tareLeg,
          baselineG' = baselineG,
          plateauG' = w,
          preLiftG' = 0,
          hasDip' = false,
          dipFromG' = 0,
          dipTroughG' = 0,
          dipQualified' = false,
          rungs' = rungs.append(initRung),
        }
      } else if (hasDip and dipQualified and effBefore != "additive" and w >= dipTroughG + MIN_DELTA) all {
        val dipG = dipFromG - dipTroughG
        val remRung = { direction: "remove", grams: dipG, fromG: dipFromG, toG: w, leg: tareLeg, initial: false }
        val baseList = if (mode == "auto" and autoLockedMode == "none" and hasInitialPlacement)
          rungs.select(r => not(r.initial and r.leg == tareLeg))
        else rungs
        all {
          mode' = mode,
          autoLockedMode' = if (mode == "auto" and autoLockedMode == "none") "inverse" else autoLockedMode,
          engineState' = "IDLE",
          hasBaseline' = hasBaseline,
          hasInitialPlacement' = false,
          hasTaredAnchor' = hasTaredAnchor,
          anchoredAfterReset' = false,
          tareLeg' = tareLeg,
          baselineG' = if (mode == "auto" and autoLockedMode == "none" and hasInitialPlacement) dipFromG else baselineG,
          plateauG' = w,
          preLiftG' = preLiftG,
          hasDip' = false,
          dipFromG' = 0,
          dipTroughG' = 0,
          dipQualified' = false,
          rungs' = if (dipG >= MIN_DELTA) baseList.append(remRung) else rungs,
        }
      } else {
        val nextLocked =
          if (effBefore == "auto") (if (rawDelta > 0) "additive" else "inverse") else autoLockedMode
        val effAfter = effectiveMode(mode, nextLocked)
        val baseList =
          if (effBefore == "auto" and effAfter == "inverse" and hasInitialPlacement)
            rungs.select(r => not(r.initial and r.leg == tareLeg))
          else rungs
        all {
          mode' = mode,
          autoLockedMode' = nextLocked,
          engineState' = "IDLE",
          hasBaseline' = hasBaseline,
          hasInitialPlacement' = false,
          hasTaredAnchor' = hasTaredAnchor,
          anchoredAfterReset' = false,
          tareLeg' = tareLeg,
          baselineG' =
            if (effBefore == "auto" and effAfter == "inverse" and hasInitialPlacement) plateauG
            else baselineG,
          plateauG' = w,
          preLiftG' = preLiftG,
          hasDip' = false,
          dipFromG' = 0,
          dipTroughG' = 0,
          dipQualified' = false,
          rungs' =
            if (effAfter == "additive" and rawDelta >= MIN_DELTA)
              baseList.append({ direction: "add", grams: rawDelta, fromG: plateauG, toG: w, leg: tareLeg, initial: false })
            else if (effAfter == "inverse" and rawDelta <= -MIN_DELTA)
              baseList.append({ direction: "remove", grams: -rawDelta, fromG: plateauG, toG: w, leg: tareLeg, initial: false })
            else
              baseList,
        }
      }
    }
  }

  action disconnectBle: bool = all {
    engineState' = "DISCONNECTED",
    hasDip' = false,
    dipFromG' = 0,
    dipTroughG' = 0,
    dipQualified' = false,
    mode' = mode,
    autoLockedMode' = autoLockedMode,
    hasBaseline' = hasBaseline,
    hasInitialPlacement' = hasInitialPlacement,
    hasTaredAnchor' = hasTaredAnchor,
    anchoredAfterReset' = anchoredAfterReset,
    tareLeg' = tareLeg,
    baselineG' = baselineG,
    plateauG' = plateauG,
    preLiftG' = 0,
    rungs' = rungs,
  }

  action resetSession: bool = all {
    mode' = mode,
    autoLockedMode' = "none",
    engineState' = "IDLE",
    hasInitialPlacement' = false,
    hasTaredAnchor' = false,
    tareLeg' = 0,
    preLiftG' = 0,
    hasDip' = false,
    dipFromG' = 0,
    dipTroughG' = 0,
    dipQualified' = false,
    rungs' = List(),
    hasBaseline' = (engineState != "DISCONNECTED" and hasBaseline),
    baselineG' =
      if (engineState == "DISCONNECTED" or not(hasBaseline) or plateauG <= ZERO_THRESHOLD) 0
      else plateauG,
    plateauG' =
      if (engineState == "DISCONNECTED" or not(hasBaseline) or plateauG <= ZERO_THRESHOLD) 0
      else plateauG,
    anchoredAfterReset' =
      (engineState != "DISCONNECTED" and hasBaseline and plateauG > ZERO_THRESHOLD),
  }

  action step = {
    nondet w = oneOf(WEIGHTS)
    nondet q = oneOf(Set(true, false))
    any {
      seedZeroBase,
      captureBaseline(w),
      tareScale,
      liftBowlOff,
      recordDip(w, q),
      settlePlateau(w),
      disconnectBle,
      resetSession,
    }
  }

  val invAllRungsPositive: bool =
    rungs.foldl(true, (ok, r) => ok and r.grams >= MIN_DELTA)

  val invAutoLockedMatchesRungs: bool =
    mode == "auto" implies (
      val currentLegRungs = rungs.select(r => r.leg == tareLeg)
      if (autoLockedMode == "none") currentLegRungs.foldl(true, (ok, r) => ok and r.initial)
      else if (autoLockedMode == "additive") currentLegRungs.foldl(true, (ok, r) => ok and r.direction == "add")
      else currentLegRungs.foldl(true, (ok, r) => ok and r.direction == "remove")
    )

  val invAdditiveOnlyAdd: bool =
    mode == "additive" implies rungs.foldl(true, (ok, r) => ok and r.direction == "add")

  val invInverseOnlyRemove: bool =
    mode == "inverse" implies rungs.foldl(true, (ok, r) => ok and r.direction == "remove")

  val invLiftSuspendedOnlyAdditive: bool =
    engineState == "LIFT_SUSPENDED" implies effectiveMode(mode, autoLockedMode) != "inverse"

  val invDisconnectedClearsDip: bool =
    engineState == "DISCONNECTED" implies not(hasDip)

  val invPlateauNeverNegativeWithoutDisconnect: bool =
    (hasBaseline and engineState != "DISCONNECTED") implies plateauG >= -ZERO_THRESHOLD

  val allInvariants: bool = and {
    invAllRungsPositive,
    invAutoLockedMatchesRungs,
    invAdditiveOnlyAdd,
    invInverseOnlyRemove,
    invLiftSuspendedOnlyAdditive,
    invDisconnectedClearsDip,
    invPlateauNeverNegativeWithoutDisconnect,
  }

  run autoInitialPlacementThenAddAndBowlLiftTest =
    initWithMode("auto")
      .then(settlePlateau(200))
      .then(settlePlateau(300))
      .then(settlePlateau(260))
      .then(liftBowlOff)
      .then(settlePlateau(320))
      .expect(
        autoLockedMode == "additive" and
        rungs.length() == 3 and
        rungs[0].grams == 200 and
        rungs[0].initial and
        rungs[1].grams == 100 and
        rungs[2].grams == 60
      )

  run autoInitialPlacementConvertsToInverseTest =
    initWithMode("auto")
      .then(settlePlateau(650))
      .then(settlePlateau(510))
      .then(settlePlateau(650))
      .then(settlePlateau(570))
      .expect(
        autoLockedMode == "inverse" and
        baselineG == 650 and
        rungs.length() == 2 and
        rungs[0].direction == "remove" and
        rungs[0].grams == 140 and
        rungs[1].direction == "remove" and
        rungs[1].grams == 80 and
        plateauG == 570
      )

  run tarePreservesFoodRungAndRestartsLadderTest =
    initWithMode("auto")
      .then(seedZeroBase)
      .then(settlePlateau(150))
      .then(tareScale)
      .then(settlePlateau(-200))
      .then(settlePlateau(100))
      .expect(
        rungs.length() == 2 and
        rungs[0].grams == 150 and
        rungs[0].leg == 0 and
        rungs[1].grams == 100 and
        rungs[1].leg == 1 and
        autoLockedMode == "additive"
      )

  run tareClearsUnassignedInitialBowlTest =
    initWithMode("auto")
      .then(settlePlateau(200))
      .then(tareScale)
      .then(settlePlateau(120))
      .expect(
        rungs.length() == 1 and
        rungs[0].grams == 120 and
        not(rungs[0].initial)
      )

  run quickDipInverseTest =
    initWithMode("inverse")
      .then(captureBaseline(650))
      .then(recordDip(510, true))
      .then(settlePlateau(650))
      .then(settlePlateau(580))
      .expect(
        rungs.length() == 2 and
        rungs[0].direction == "remove" and
        rungs[0].grams == 140 and
        rungs[0].toG == 650 and
        rungs[1].grams == 70
      )

  run unqualifiedBlipIgnoredTest =
    initWithMode("inverse")
      .then(captureBaseline(650))
      .then(recordDip(510, false))
      .then(settlePlateau(650))
      .expect(rungs.length() == 0 and not(hasDip))

  run disconnectReanchorNoFalseDeltaTest =
    initWithMode("additive")
      .then(captureBaseline(0))
      .then(settlePlateau(500))
      .then(disconnectBle)
      .then(settlePlateau(0))
      .expect(engineState == "IDLE" and plateauG == 0 and rungs.length() == 1)

  run seedZeroBaseDirectRungTest =
    initWithMode("auto")
      .then(seedZeroBase)
      .then(settlePlateau(165))
      .expect(
        baselineG == 0 and
        rungs.length() == 1 and
        rungs[0].direction == "add" and
        rungs[0].grams == 165
      )

  run syncedResetKeepsWeightAndMeasuresNextDeltaTest =
    initWithMode("auto")
      .then(settlePlateau(200))
      .then(settlePlateau(300))
      .then(resetSession)
      .then(settlePlateau(300))
      .then(settlePlateau(380))
      .expect(
        rungs.length() == 1 and
        rungs[0].direction == "add" and
        rungs[0].grams == 80 and
        plateauG == 380 and
        not(anchoredAfterReset)
      )

  run syncedResetThenEmptyPanReanchorsZeroTest =
    initWithMode("auto")
      .then(settlePlateau(300))
      .then(resetSession)
      .then(settlePlateau(0))
      .then(settlePlateau(200))
      .expect(
        rungs.length() == 1 and
        rungs[0].direction == "add" and
        rungs[0].grams == 200 and
        plateauG == 200
      )

  run syncedResetThenPartialLiftEntersInverseTest =
    initWithMode("auto")
      .then(settlePlateau(650))
      .then(resetSession)
      .then(settlePlateau(510))
      .expect(
        autoLockedMode == "inverse" and
        rungs.length() == 1 and
        rungs[0].direction == "remove" and
        rungs[0].grams == 140
      )

  run autoBowlLiftAddFoodTest =
    initWithMode("auto")
      .then(settlePlateau(200))
      .then(liftBowlOff)
      .then(settlePlateau(320))
      .expect(
        autoLockedMode == "additive" and
        rungs.length() == 2 and
        rungs[0].direction == "add" and
        rungs[0].grams == 200 and
        rungs[0].initial and
        rungs[1].direction == "add" and
        rungs[1].grams == 120 and
        plateauG == 320
      )
}
