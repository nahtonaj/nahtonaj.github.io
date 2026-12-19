module manualLogging {
  type LoggedMeal = {
    day: int,
    grams: int,
    kcal: int,
  }

  var currentDay: int
  var appDateKey: int
  var sheetOpen: bool
  var weightEmpty: bool
  var weightGrams: int
  var hasLeadingZero: bool
  var dbOpen: bool
  var recencyWriteFails: bool
  var loggedMeals: List[LoggedMeal]
  var visibleTodayCount: int
  var scaleConnected: bool
  var mealsSectionVisible: bool
  var toastVisible: bool
  var offlineMode: bool
  var pwaSiblingDateKey: int
  var pwaSiblingVisibleCount: int

  pure def countDayMeals(meals: List[LoggedMeal], dayKey: int): int =
    meals.foldl(0, (acc, m) => if (m.day == dayKey) acc + 1 else acc)

  action init = all {
    currentDay' = 1,
    appDateKey' = 1,
    sheetOpen' = false,
    weightEmpty' = false,
    weightGrams' = 100,
    hasLeadingZero' = false,
    dbOpen' = true,
    recencyWriteFails' = false,
    loggedMeals' = List(),
    visibleTodayCount' = 0,
    scaleConnected' = false,
    mealsSectionVisible' = true,
    toastVisible' = false,
    offlineMode' = false,
    pwaSiblingDateKey' = 1,
    pwaSiblingVisibleCount' = 0,
  }

  action openWeightFood: bool = all {
    not(sheetOpen),
    sheetOpen' = true,
    currentDay' = currentDay,
    appDateKey' = appDateKey,
    weightEmpty' = weightEmpty,
    weightGrams' = weightGrams,
    hasLeadingZero' = hasLeadingZero,
    dbOpen' = dbOpen,
    recencyWriteFails' = recencyWriteFails,
    loggedMeals' = loggedMeals,
    visibleTodayCount' = visibleTodayCount,
    scaleConnected' = scaleConnected,
    mealsSectionVisible' = mealsSectionVisible,
    toastVisible' = toastVisible,
    offlineMode' = offlineMode,
    pwaSiblingDateKey' = pwaSiblingDateKey,
    pwaSiblingVisibleCount' = pwaSiblingVisibleCount,
  }

  action clearWeight: bool = all {
    sheetOpen,
    weightEmpty' = true,
    weightGrams' = 0,
    hasLeadingZero' = false,
    currentDay' = currentDay,
    appDateKey' = appDateKey,
    sheetOpen' = sheetOpen,
    dbOpen' = dbOpen,
    recencyWriteFails' = recencyWriteFails,
    loggedMeals' = loggedMeals,
    visibleTodayCount' = visibleTodayCount,
    scaleConnected' = scaleConnected,
    mealsSectionVisible' = mealsSectionVisible,
    toastVisible' = toastVisible,
    offlineMode' = offlineMode,
    pwaSiblingDateKey' = pwaSiblingDateKey,
    pwaSiblingVisibleCount' = pwaSiblingVisibleCount,
  }

  action enterSanitizedWeight(g: int): bool = all {
    sheetOpen,
    g >= 1,
    weightEmpty' = false,
    weightGrams' = g,
    hasLeadingZero' = false,
    currentDay' = currentDay,
    appDateKey' = appDateKey,
    sheetOpen' = sheetOpen,
    dbOpen' = dbOpen,
    recencyWriteFails' = recencyWriteFails,
    loggedMeals' = loggedMeals,
    visibleTodayCount' = visibleTodayCount,
    scaleConnected' = scaleConnected,
    mealsSectionVisible' = mealsSectionVisible,
    toastVisible' = toastVisible,
    offlineMode' = offlineMode,
    pwaSiblingDateKey' = pwaSiblingDateKey,
    pwaSiblingVisibleCount' = pwaSiblingVisibleCount,
  }

  action tapFoodToLog(kcalPer100g: int, servingG: int): bool = all {
    sheetOpen,
    kcalPer100g >= 0,
    servingG >= 1,
    val effectiveG = if (not(weightEmpty) and weightGrams >= 1) weightGrams else servingG
    val nextMeals = loggedMeals.append({
      day: currentDay,
      grams: effectiveG,
      kcal: (kcalPer100g * effectiveG) / 100,
    })
    val nextCount = countDayMeals(nextMeals, currentDay)
    all {
      dbOpen' = true,
      appDateKey' = currentDay,
      sheetOpen' = false,
      loggedMeals' = nextMeals,
      visibleTodayCount' = nextCount,
      toastVisible' = true,
      // BroadcastChannel notifies open sibling PWA/tab views synchronously on commit
      pwaSiblingDateKey' = if (pwaSiblingDateKey == currentDay) pwaSiblingDateKey else currentDay,
      pwaSiblingVisibleCount' = nextCount,
      currentDay' = currentDay,
      weightEmpty' = weightEmpty,
      weightGrams' = weightGrams,
      hasLeadingZero' = hasLeadingZero,
      recencyWriteFails' = recencyWriteFails,
      scaleConnected' = scaleConnected,
      mealsSectionVisible' = true,
      offlineMode' = offlineMode,
    }
  }

  action toggleOffline: bool = all {
    offlineMode' = not(offlineMode),
    currentDay' = currentDay,
    appDateKey' = appDateKey,
    sheetOpen' = sheetOpen,
    weightEmpty' = weightEmpty,
    weightGrams' = weightGrams,
    hasLeadingZero' = hasLeadingZero,
    dbOpen' = dbOpen,
    recencyWriteFails' = recencyWriteFails,
    loggedMeals' = loggedMeals,
    visibleTodayCount' = visibleTodayCount,
    scaleConnected' = scaleConnected,
    mealsSectionVisible' = mealsSectionVisible,
    toastVisible' = toastVisible,
    pwaSiblingDateKey' = pwaSiblingDateKey,
    pwaSiblingVisibleCount' = pwaSiblingVisibleCount,
  }

  action dismissToast: bool = all {
    toastVisible,
    toastVisible' = false,
    currentDay' = currentDay,
    appDateKey' = appDateKey,
    sheetOpen' = sheetOpen,
    weightEmpty' = weightEmpty,
    weightGrams' = weightGrams,
    hasLeadingZero' = hasLeadingZero,
    dbOpen' = dbOpen,
    recencyWriteFails' = recencyWriteFails,
    loggedMeals' = loggedMeals,
    visibleTodayCount' = visibleTodayCount,
    scaleConnected' = scaleConnected,
    mealsSectionVisible' = mealsSectionVisible,
    offlineMode' = offlineMode,
    pwaSiblingDateKey' = pwaSiblingDateKey,
    pwaSiblingVisibleCount' = pwaSiblingVisibleCount,
  }

  action toggleRecencyFailure: bool = all {
    recencyWriteFails' = not(recencyWriteFails),
    currentDay' = currentDay,
    appDateKey' = appDateKey,
    sheetOpen' = sheetOpen,
    weightEmpty' = weightEmpty,
    weightGrams' = weightGrams,
    hasLeadingZero' = hasLeadingZero,
    dbOpen' = dbOpen,
    loggedMeals' = loggedMeals,
    visibleTodayCount' = visibleTodayCount,
    scaleConnected' = scaleConnected,
    mealsSectionVisible' = mealsSectionVisible,
    toastVisible' = toastVisible,
    offlineMode' = offlineMode,
    pwaSiblingDateKey' = pwaSiblingDateKey,
    pwaSiblingVisibleCount' = pwaSiblingVisibleCount,
  }

  action closeDbVersionChange: bool = all {
    dbOpen' = false,
    currentDay' = currentDay,
    appDateKey' = appDateKey,
    sheetOpen' = sheetOpen,
    weightEmpty' = weightEmpty,
    weightGrams' = weightGrams,
    hasLeadingZero' = hasLeadingZero,
    recencyWriteFails' = recencyWriteFails,
    loggedMeals' = loggedMeals,
    visibleTodayCount' = visibleTodayCount,
    scaleConnected' = scaleConnected,
    mealsSectionVisible' = mealsSectionVisible,
    toastVisible' = toastVisible,
    offlineMode' = offlineMode,
    pwaSiblingDateKey' = pwaSiblingDateKey,
    pwaSiblingVisibleCount' = pwaSiblingVisibleCount,
  }

  action advanceMidnight: bool = all {
    currentDay < 10,
    currentDay' = currentDay + 1,
    appDateKey' = appDateKey,
    sheetOpen' = sheetOpen,
    weightEmpty' = weightEmpty,
    weightGrams' = weightGrams,
    hasLeadingZero' = hasLeadingZero,
    dbOpen' = dbOpen,
    recencyWriteFails' = recencyWriteFails,
    loggedMeals' = loggedMeals,
    visibleTodayCount' = visibleTodayCount,
    scaleConnected' = scaleConnected,
    mealsSectionVisible' = mealsSectionVisible,
    toastVisible' = toastVisible,
    offlineMode' = offlineMode,
    pwaSiblingDateKey' = pwaSiblingDateKey,
    pwaSiblingVisibleCount' = pwaSiblingVisibleCount,
  }

  action resumeAppSyncDate: bool = all {
    appDateKey' = currentDay,
    visibleTodayCount' = countDayMeals(loggedMeals, currentDay),
    pwaSiblingDateKey' = currentDay,
    pwaSiblingVisibleCount' = countDayMeals(loggedMeals, currentDay),
    currentDay' = currentDay,
    sheetOpen' = sheetOpen,
    weightEmpty' = weightEmpty,
    weightGrams' = weightGrams,
    hasLeadingZero' = hasLeadingZero,
    dbOpen' = dbOpen,
    recencyWriteFails' = recencyWriteFails,
    loggedMeals' = loggedMeals,
    scaleConnected' = scaleConnected,
    mealsSectionVisible' = true,
    toastVisible' = toastVisible,
    offlineMode' = offlineMode,
  }

  action toggleScaleConnected: bool = all {
    scaleConnected' = not(scaleConnected),
    mealsSectionVisible' = true,
    currentDay' = currentDay,
    appDateKey' = appDateKey,
    sheetOpen' = sheetOpen,
    weightEmpty' = weightEmpty,
    weightGrams' = weightGrams,
    hasLeadingZero' = hasLeadingZero,
    dbOpen' = dbOpen,
    recencyWriteFails' = recencyWriteFails,
    loggedMeals' = loggedMeals,
    visibleTodayCount' = visibleTodayCount,
    toastVisible' = toastVisible,
    offlineMode' = offlineMode,
    pwaSiblingDateKey' = pwaSiblingDateKey,
    pwaSiblingVisibleCount' = pwaSiblingVisibleCount,
  }

  action step = {
    nondet g = oneOf(Set(50, 73, 100, 150))
    nondet kcal = oneOf(Set(120, 165, 250))
    any {
      openWeightFood,
      clearWeight,
      enterSanitizedWeight(g),
      tapFoodToLog(kcal, 100),
      toggleOffline,
      dismissToast,
      toggleRecencyFailure,
      closeDbVersionChange,
      advanceMidnight,
      resumeAppSyncDate,
      toggleScaleConnected,
    }
  }

  val invNeverLeadingZero: bool = not(hasLeadingZero)

  val invMealsAlwaysVisible: bool = mealsSectionVisible

  val invPositiveLoggedMeals: bool =
    loggedMeals.foldl(true, (ok, m) => ok and m.grams >= 1)

  val invSyncedVisibleCount: bool =
    (appDateKey == currentDay and not(sheetOpen)) implies
      visibleTodayCount == countDayMeals(loggedMeals, currentDay)

  val invSiblingPwaSynced: bool =
    (pwaSiblingDateKey == currentDay and not(sheetOpen)) implies
      pwaSiblingVisibleCount == countDayMeals(loggedMeals, currentDay)

  val allInvariants: bool = and {
    invNeverLeadingZero,
    invMealsAlwaysVisible,
    invPositiveLoggedMeals,
    invSyncedVisibleCount,
    invSiblingPwaSynced,
  }

  run clearWeightType73AndLogDespiteRecencyFailTest =
    init
      .then(openWeightFood)
      .then(clearWeight)
      .then(enterSanitizedWeight(73))
      .then(toggleRecencyFailure)
      .then(closeDbVersionChange)
      .then(tapFoodToLog(165, 100))
      .expect(
        not(sheetOpen) and
        loggedMeals.length() == 1 and
        loggedMeals[0].grams == 73 and
        loggedMeals[0].kcal == 120 and
        visibleTodayCount == 1 and
        not(hasLeadingZero)
      )

  run midnightRolloverAndLogShowsTodayMealTest =
    init
      .then(openWeightFood)
      .then(tapFoodToLog(200, 100))
      .then(advanceMidnight)
      .then(resumeAppSyncDate)
      .then(openWeightFood)
      .then(tapFoodToLog(150, 100))
      .expect(appDateKey == 2 and visibleTodayCount == 1 and loggedMeals.length() == 2)

  run scaleConnectedStillShowsMealsTest =
    init
      .then(toggleScaleConnected)
      .expect(scaleConnected and mealsSectionVisible)
}
