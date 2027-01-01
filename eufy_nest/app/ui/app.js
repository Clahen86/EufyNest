/* EufyNest - the add-on's own page. Plain JS, no build, no CDN. Danish and English (Home Assistant's language). */
"use strict";

const T = {
  da: {
    grp: { title: "Hvem er hvem?", colours: ["🟥 Rød", "🟦 Blå", "🟨 Gul", "🟩 Grøn"], pick: "Vælg…", saved: "Gemt: {n}",
           people: "Personer", animals: "🐾 Dyr", undo: "Fortryd valget", undone: "Valget er fortrudt", seenAnimal: "dyr?" },
    tabs: { cams: "Kameraer", visits: "Besøg", people: "Personer", cars: "Biler", settings: "Indstillinger", status: "Status" },
    battery: "Batteri", solar: "Sol", mains: "Fast strøm", charging: "lader", offline: "Offline", lowOff: "Offline – lavt batteri",
    signal: ["Intet signal", "Svagt signal", "Godt signal", "Stærkt signal", "Fuldt signal"],
    live: "Live", close: "Luk", liveLeft: "Stopper om {s} sek. for at spare batteriet", liveMains: "Fast strøm – ingen tidsgrænse", liveStart: "Henter live …", liveFailed: "Kameraet svarede ikke. Prøv igen om lidt.", liveNoHa: "Live kan ikke åbnes her. Åbn live fra kortet på dit dashboard.", liveEnded: "Live er stoppet for at spare batteriet.",
    noCams: "Ingen kameraer endnu. Er appen logget ind hos Eufy?",
    searchPh: "Søg: navn, bil, kamera, i dag, dyr …", noMatch: "Ingen besøg passer på søgningen.",
    all: "Alle", fUnknown: "Ukendte", fPackages: "Pakker", pkgDelivered: "Pakke leveret", pkgTaken: "Pakke taget", pkgStranded: "Pakke ligger der stadig", fPeople: "Personer", fCars: "Biler", fAnimals: "Dyr", fRang: "Ringede", noVisits: "Ingen besøg endnu.",
    likely: "sandsynligvis", carUnknown: "Bil, ukendt plade", and: "og", clip: "Klip",
    cv: { soon: "Syn snart", nextInspection: "Næste syn", inDays: "om {n} dage", hp: "hk", firstReg: "Første registrering", fuel: "Drivmiddel",
           power: "Motor", engine: "Slagvolumen", body: "Karrosseri", doors: "Døre", seats: "Sæder", ownWeight: "Egenvægt", totalWeight: "Totalvægt",
           towbar: "Anhængertræk", yes: "Ja", no: "Nej", lastInspection: "Sidste syn", mileage: "Km ved syn", mot: "MOT", tax: "Afgift" },
    fixPlate: "Ret plade", fixPlateAsk: "Den rigtige plade:", fixPlateTxt: "Ret det, der blev læst – eller vælg en af de gemte biler.",
    savedCars: "Gemte biler", mergeAsk: "Der er allerede en bil med den plade – slå dem sammen?", merged: "Slået sammen",
    addCar: "Tilføj bil", addCarPlate: "Nummerplade", addCarName: "Navn", addCarNamePh: "Fx Familiebilen",
    addCarMissing: "Skriv både plade og navn", addCarBad: "Det ligner ikke en nummerplade",
    plateIsCar: "Det var {n}", plateFixed: "Pladen er rettet", fixPlateBad: "Pladen kunne ikke rettes",
    home: "Hjemme", away: "Ude", homeSeen: "Hjemme · sidst set {t} ved {c}", presSrc: { camera: "kamera", phone: "telefon" }, learntShort: "{n} billeder · {nt} om natten",
    learntFaces: "Lærte ansigter", noFacesYet: "Ingen endnu – tilføj et billede eller navngiv et besøg.", lastVisits: "Seneste besøg",
    addPerson: "Tilføj person", removePerson: "Fjern", delVisitSheet: "Slet besøg",
    lookup2: { ok: "Fundet: {w}", no_key: "Ingen nøgle – skriv den under Indstillinger → Læs nummerplader",
               not_found: "Pladen {p} findes ikke – er den læst rigtigt? Ret den under Biler", bad_key: "Forkert nøgle",
               no_answer: "Ingen svar fra {p}", no_country: "Bilopslag findes ikke for dit land", done: "Slået op" },
    colours: { white: "hvid", black: "sort", grey: "grå", red: "rød", blue: "blå", green: "grøn", yellow: "gul", brown: "brun", orange: "orange" },
    person: "Person", car: "Bil", bicycle: "Cykel", motorcycle: "Motorcykel", animal: "Dyr", rang: "ringede på", motion: "Bevægelse", unknown: "Ukendt person", maybe: "måske",
    itsWho: "Hvem er det?", itsX: "Det er {n}", taught: "Lært: {n} ✓", newPerson: "Ny person…", noFace: "Kunne ikke finde et ansigt i klippet.",
    addPhoto: "Tilføj billede", photoBusy: "Lærer billede {i} af {n} …", photoDone: "{k} af {n} lært", photoNone: "Intet tydeligt ansigt i billedet", photoPoor: "Ansigtet er for utydeligt til at lære (drejet, sløret eller mørkt)",
    photoWhich: "Hvilket ansigt?", photoNoneOf: "Ingen af dem", photoBig: "Billedet er for stort (højst 10 MB)", photoBad: "Filen kunne ikke læses som et billede",
    an: { title: "Dyr", which: "Hvilket dyr?", notX: "Ikke {n}?", namePh: "Navn, fx Felix", kinds: { cat: "Kat", dog: "Hund", other: "Andet" },
          unknown: "Ukendt dyr", saved: "Gemt: {n}", unset: "Sat til ukendt", pics: "{n} billeder", learnt: "Lærte billeder",
          none: "Ingen dyr endnu. Tilføj dit dyr med et billede herunder – eller tryk på et dyr på et besøg.",
          addPh: "Dyrets navn", add: "Tilføj billede", needName: "Skriv dyrets navn først", busy: "Lærer billede {i} af {n} …",
          done: "{k} af {n} lært", noneIn: "Intet tydeligt dyr i billedet – prøv et nærmere billede", wait: "Genkendelsen er optaget – prøv igen om lidt" },
    drove: { sure: "{n} kørte {c} {t}", maybe: "Sandsynligvis {n}, der kørte {c} {t}", title: "Hvem kørte" },
    why: { height: "højde", clothes: "tøj", habit: "vane", car: "bil", look: "udseende" },
    wholeVisit: "Hele besøget",
    tl: { title: "Dagen", home: "Hjem", out: "Ud", seen: "Set", none: "Intet set den dag." },
    eufyOpen: "Eufy: {n} – hvilket ansigt?",
    addPersonVisit: "Tilføj person", noFaceOpt: "Uden ansigt", unknownShort: "Ukendt",
    notX: "Ikke {n}?", pickFace: "Tryk på ansigtet – så navnet:", unknownBtn: "Ukendt",
    correctTxt: "Det, der blev lært om {n} fra dette besøg, fjernes. Vælg det rigtige navn.", corrected: "Rettet – ikke {n}",
    delPrintAsk: "Slette dette billede? Det, der blev lært fra det, glemmes.",
    notFaces: "Rettet: ikke {n}", delNegAsk: "Fortryde denne rettelse? Ansigtet kan så igen blive genkendt som denne person.",
    noFaceHere: "Der er intet tydeligt ansigt fra dette besøg – navnet sættes på besøget, men ansigtet læres ikke.",
    namedOnly: "Sat til {n} – ansigtet kunne ikke læres fra dette besøg",
    visitGone: "Besøget findes ikke længere.", delVisit: "Slet besøget", clipDeleted: "Klippet er slettet.",
    delVisitAsk: "Slette hele besøget – klip, billede og navne? Det, der er lært om ansigter, bevares.",
    delAll: "Slet alle klip", delAllAsk: "Slette alle klip og billeder ({x})? Det, der er lært om ansigter, bevares.", freed: "{x} frigjort", noClip: "Klippet er ikke hentet",
    today: "I dag", yesterday: "I går",
    household: "Husstanden", livesHere: "Bor her", guestsH: "Gæster", guestTag: "Gæst", toGuests: "Flyt til gæster", toHome: "Flyt til bor her",
    guestsNone: "Ingen gæster endnu. Bedsteforældre og venner kan flyttes hertil – så ved systemet, hvem der bor her.",
    guestsTxt: "Gæster genkendes som alle andre, men får ikke hjemme/ude, og besøget hedder \"Besøg af …\".",
    movedGuest: "{n} er flyttet til gæster", movedHome: "{n} bor her nu", addName: "Tilføj et navn", add: "Tilføj", rename: "Omdøb", remove: "Slet", save: "Gem", cancel: "Annullér",
    learnt: "{n} billeder lært ({d} om dagen, {nt} om natten)", nudgeFirst: "Tryk \"Det er …\" på et besøg for at lære det første billede", nudgeNight: "Lær 1 billede om natten – kameraerne ser sort-hvidt der",
    nudgeMore: "Lær et par billeder mere, så genkender den bedre", noPeople: "Skriv husstandens navne, så kan beskederne spørge \"Hvem er det?\"",
    howTeach: "Du lærer ansigter ved at trykke på et navn på et besøg med en ukendt person – her eller i beskeden på telefonen.",
    confirmRemove: "Slette {n}? Det, der er lært om personen, glemmes.",
    noCars: "Ingen gemte biler. Når en ny bil ses, spørger beskeden, om du vil gemme den.", lookup: "Slå op igen", carsOff: "Nummerplader er slået fra.",
    s: {
      notify: "Beskeder", phones: "Send til", noPhones: "Ingen telefoner med Home Assistant-appen fundet.",
      kinds: "Giv besked ved", kind: { person: "En person", car: "En bil", animal: "Et dyr", ring: "Nogen ringer på", package: "Pakker" },
      noPackages: "Ingen af dine kameraer kan se pakker",
      skipKnown: "Ingen besked, når det kun er nogen, der bor her",
      unknownPet: "Besked om ukendte dyr", unknownPetTxt: "Et dyr, I ikke har givet navn, giver besked",
      quick: "Hurtige svar", quickTxt: "Når det ringer, får beskeden op til 3 knapper – tryk, og dørklokken siger svaret. Eufys egne svar er indtalt på engelsk; vil du have dem på dansk, så indtal dine egne under Hurtige svar i Eufy-appen – de kommer så med her.", quickMax: "Højst 3 hurtige svar", quickOff: "Ingen (slået fra)",
      lvl: { title: "Genkendelse", low: "Let", normal: "Normal", high: "Høj", custom: "Tilpasset", rec: "anbefalet",
        txt: { low: "Til en lille maskine (Raspberry Pi 4, HA Green): ansigter, farver og let krop og tøj.", normal: "Til en almindelig mini-pc: også stærk krop og tøj – kender folk bagfra.",
          high: "Til en stærk maskine: også flere billeder pr. klip – bedst genkendelse.", custom: "Du har selv valgt delene under Avanceret." },
        heavy: "Kan gøre din maskine langsom – den springer det tunge over, når den har travlt.", adv: "Avanceret",
        parts: { reid: ["Krop og tøj", "Kender den samme person bagfra – højst \"sandsynligvis\"."],
          bodyplus: ["Stærk krop og tøj", "En større model, kun når ansigtet mangler. Lærer af besøg med sikkert navn og kan selv give et sikkert navn."],
          allframes: ["Flere billeder pr. klip", "Leder efter ansigtet i flere billeder og tager det skarpeste."] },
        cost: "Målt her: krop og tøj {r} ms pr. klip.", costStrong: "Stærk krop og tøj {r} ms pr. person." },
      recog: "Hvad skal appen gøre", clips: ["Hent klip efter bevægelse", "Optagelsen hentes fra HomeBase'en – kameraet vækkes ikke."],
      detect: ["Genkend personer, biler og dyr", "Færre falske beskeder: blade og skygger sorteres fra."],
      faces: ["Genkend ansigter", "\"Mor ved Fordør\" i stedet for \"Person\". Kun ansigter, du selv lærer den."],
      plates: ["Læs nummerplader", "Spørger én gang, om en ny bil skal gemmes – kun gemte biler huskes."],
      presence: ["Hvem er hjemme", "Ud fra hvilken vej folk går forbi kameraerne."],
      presencePersons: ["Brug til HA's personer", "Personerne i Home Assistant følger kamera og telefon samlet. Slå fra, så får de deres egne trackere igen."],
      neededBy: "Bruges af: {x}", lockedBy: "{a} kan ikke slås fra, fordi {x} bruger dem.", turnsOn: "Slår også {x} til",
      cams: "Kameraer", alwaysLive: "Altid live", alwaysLiveTxt: "Kun for kameraer på fast strøm – et batteri ville tømmes.",
      role: "Ser", roles: { door: "Døren", outside_in: "Udenfor (kommer hjem mod kameraet)", outside_out: "Udenfor (går ud mod kameraet)", none: "Bruges ikke" },
      keep: "Gem klip i", hours: "{n} timer", maxMb: "Højst", adv: "Avanceret", frigate: "Frigate", compreface: "CompreFace",
      guide: "Kør guiden igen", keyTitle: "Nøgle til bilopslag", keyHint: "Mærke, model og farve på gemte biler. Gratis nøgle på", keyPh: "Indsæt nøglen",
      keyOk: "Nøglen virker", keyBad: "Forkert nøgle", log: ["Logniveau", "Debug skriver også hvorfor ting sker i appens log (live, klip der ikke blev fundet). Normalt Info."], rtsp: ["Del kameraerne med Frigate", "Kameraer på fast strøm live, batterikameraer som klip efter hvert besøg."],
    },
    names: { clips: "Hent klip", detect: "Genkend personer, biler og dyr", faces: "Genkend ansigter", plates: "Læs nummerplader", presence: "Hvem er hjemme", presence_persons: "Brug til HA's personer" },
    st: {
      conn: "Forbindelse", connOk: "Forbundet til Eufy", connBad: "Ikke forbundet til Eufy", stationOk: "{n}: svarer", stationBad: "{n}: svarer ikke – prøver igen",
      use: "Appens forbrug", cpu: "Processor", ram: "Hukommelse", disk: "Plads tilbage", clips: "Klip",
      problems: "Seneste problemer", noProblems: "Ingen problemer.", missing: "Mangler",
      p: { station_down: "HomeBase'en svarede ikke i en halv time", station_recovering: "Forbindelsen til HomeBase'en blev genoprettet", code: "Eufy bad om en kode",
           captcha: "Eufy bad om en billedkode", clip_failed: "Et klip kunne ikke hentes", clip_missing: "Der lå intet klip på HomeBase'en" },
      m: { login: "Appen er ikke logget ind hos Eufy – udfyld login under appens Konfiguration.", code: "Eufy venter på en kode – skriv den herunder.",
           no_phone: "Vælg en telefon under Indstillinger, ellers kommer der ingen beskeder.", no_names: "Skriv husstandens navne under Personer for at kunne lære ansigter.",
           faces_need_detect: "Slå \"Genkend personer, biler og dyr\" til for at genkende ansigter.", compreface_missing: "CompreFace er valgt, men ikke forbundet – se Indstillinger → Avanceret.",
           plate_key: "Indtast en nøgle til bilopslag for at se mærke og model." },
      version: "Version",
    },
    code: "Kode fra Eufy", sendCode: "Send", codeHelp: "Eufy har sendt en kode til kontoens e-mail.",
    g: {
      title: "Kom i gang", next: "Næste", back: "Tilbage", skip: "Spring over", done: "Færdig",
      login: "Forbindelse til Eufy", loginOk: "Appen er logget ind hos Eufy, og {n} kameraer er fundet.", loginWait: "Appen er ikke logget ind endnu. Udfyld Eufy-login under appens Konfiguration i Home Assistant, og kom tilbage.",
      phones: "Hvor skal beskederne komme?", names: "Hvem bor her?", namesTxt: "Navnene bruges, når en besked spørger \"Hvem er det?\". Du kan altid ændre dem.",
      features: "Hvad vil du have?", featuresTxt: "Forslag ud fra dine kameraer – du kan ændre det når som helst.",
      summary: "Klar!", summaryTxt: "Sådan er det sat op:", sumPhones: "Beskeder til: {x}", sumNone: "Ingen beskeder", sumNames: "Husstanden: {x}",
    },
    f: {
      intro: "Frigate er et separat program, der optager og genkender. EufyNest kan dele kameraerne med det.",
      missing: "Frigate er ikke fundet. Du behøver det ikke – EufyNest genkender selv personer, biler, dyr og ansigter.",
      install: "Installér Frigate", found: "Frigate er fundet.", foundNoApi: "Frigate er fundet, men dens indstillinger kan ikke ændres herfra. Kopiér teksten og sæt den ind i Frigates config.yml (Frigate → Indstillinger → Konfiguration).",
      rtspOff: "Slå \"Del kameraerne med Frigate\" til først.", perCam: "Sådan deles kameraerne:", modeLive: "Live hele tiden, optages i Frigate",
      modeReplay: "Klippet afspilles efter hvert besøg (20–40 sek. forsinket) – batteriet skånes", auto: "Tilføj til Frigate automatisk",
      preview: "Det her ændres i Frigates indstillinger:", confirm: "Ja, tilføj og genstart Frigate", copied: "Kopieret", copy: "Kopiér",
      added: "Tilføjet. Frigate genstarter. Den gamle opsætning er gemt.", undo: "Fortryd", undone: "Den gamle opsætning er sat tilbage.",
    },
    c: {
      honest: "EufyNests egen ansigtsgenkendelse er som regel nok. CompreFace er et separat program, der kræver 2–4 GB hukommelse.",
      missing: "CompreFace er ikke fundet.", install: "Hjælp til at installere", found: "CompreFace er fundet på {u}.",
      connect: "Forbind", email: "CompreFace-e-mail", password: "CompreFace-adgangskode", once: "Bruges kun nu – gemmes ikke.",
      orKey: "Eller indsæt en nøgle til genkendelse", key: "Nøgle", connected: "CompreFace er forbundet.",
      copyTaught: "Personer, du allerede har lært, kan ikke flyttes: EufyNest gemmer kun aftryk, ikke billeder. Det, du lærer fra nu af, læres begge steder.",
    },
    cs: {
      open: "Kameraets indstillinger", person: "Seneste genkendte person (Eufy)", noPerson: "Ingen endnu", lastEvent: "Seneste hændelse",
      none: "Ingen endnu", info: "Oplysninger", switches: "Til og fra", choices: "Valg", temperature: "Batteritemperatur", rssi: "Wi-fi (dBm)",
      battery: "Batteri", signal: "Signal", charging: "Lader", saved: "Gemt", reboot: "Genstart HomeBase", rebootAsk: "Genstarte HomeBase'en? Kameraerne er væk et par minutter.",
      alarmOff: "Stop alarmen", done: "Sendt", wakes: "En ændring sendes til kameraet – et batterikamera vækkes én gang.",
      kinds: { motion: "Bevægelse", person: "Person", ring: "Ringede", pet: "Dyr", vehicle: "Bil" },
    },
    bd: { btn: "Grænse", tip: "Tegn en grænse ved udkørslen for færre fejl", tipGo: "Tegn grænse", tipNo: "Ikke nu", lines: "{n} streger", line1: "1 streg", none: "Ingen streger" },
    err: { no_ha: "Home Assistant er ikke forbundet til appen lige nu.", needed: "Kan ikke slås fra, fordi det bruges af: {x}", failed: "Det lykkedes ikke: {x}" },
    ago: { s: "lige nu", m: "{n} min. siden", h: "{n} t. siden", d: "{n} d. siden" },
  },
  en: {
    grp: { title: "Who is who?", colours: ["🟥 Red", "🟦 Blue", "🟨 Yellow", "🟩 Green"], pick: "Choose…", saved: "Saved: {n}",
           people: "People", animals: "🐾 Animals", undo: "Undo the choice", undone: "Choice undone", seenAnimal: "animal?" },
    tabs: { cams: "Cameras", visits: "Visits", people: "People", cars: "Cars", settings: "Settings", status: "Status" },
    battery: "Battery", solar: "Solar", mains: "Mains", charging: "charging", offline: "Offline", lowOff: "Offline – low battery",
    signal: ["No signal", "Weak signal", "Good signal", "Strong signal", "Full signal"],
    live: "Live", close: "Close", liveLeft: "Stops in {s} s to save the battery", liveMains: "Mains – no time limit", liveStart: "Getting live …", liveFailed: "The camera didn't answer. Try again in a moment.", liveNoHa: "Live can't be opened here. Open live from the card on your dashboard.", liveEnded: "Live stopped to save the battery.",
    noCams: "No cameras yet. Is the app logged in to Eufy?",
    searchPh: "Search: name, car, camera, today, animal …", noMatch: "No visits match the search.",
    all: "All", fUnknown: "Unknown", fPackages: "Packages", pkgDelivered: "Package delivered", pkgTaken: "Package taken", pkgStranded: "Package still there", fPeople: "People", fCars: "Cars", fAnimals: "Animals", fRang: "Rang", noVisits: "No visits yet.",
    likely: "probably", carUnknown: "Car, plate unknown", and: "and", clip: "Clip",
    cv: { soon: "Inspection soon", nextInspection: "Next inspection", inDays: "in {n} days", hp: "hp", firstReg: "First registered", fuel: "Fuel",
           power: "Engine power", engine: "Engine size", body: "Body", doors: "Doors", seats: "Seats", ownWeight: "Kerb weight", totalWeight: "Gross weight",
           towbar: "Towbar", yes: "Yes", no: "No", lastInspection: "Last inspection", mileage: "Mileage at inspection", mot: "MOT", tax: "Tax" },
    fixPlate: "Correct plate", fixPlateAsk: "The right plate:", fixPlateTxt: "Correct what was read – or pick one of the saved cars.",
    savedCars: "Saved cars", mergeAsk: "There's already a car with that plate – merge them?", merged: "Merged",
    addCar: "Add car", addCarPlate: "Number plate", addCarName: "Name", addCarNamePh: "E.g. Family car",
    addCarMissing: "Type both plate and name", addCarBad: "That doesn't look like a number plate",
    plateIsCar: "It was {n}", plateFixed: "The plate is corrected", fixPlateBad: "The plate couldn't be corrected",
    home: "Home", away: "Away", homeSeen: "Home · last seen {t} at {c}", presSrc: { camera: "camera", phone: "phone" }, learntShort: "{n} pictures · {nt} at night",
    learntFaces: "Learnt faces", noFacesYet: "None yet – add a picture or name a visit.", lastVisits: "Last visits",
    addPerson: "Add person", removePerson: "Remove", delVisitSheet: "Delete visit",
    lookup2: { ok: "Found: {w}", no_key: "No key – enter it under Settings → Read number plates",
               not_found: "The plate {p} doesn't exist – was it read right? Fix it under Cars", bad_key: "Wrong key",
               no_answer: "No answer from {p}", no_country: "Car lookup isn't available for your country", done: "Looked up" },
    colours: { white: "white", black: "black", grey: "grey", red: "red", blue: "blue", green: "green", yellow: "yellow", brown: "brown", orange: "orange" },
    person: "Person", car: "Car", bicycle: "Bicycle", motorcycle: "Motorcycle", animal: "Animal", rang: "rang the bell", motion: "Motion", unknown: "Unknown person", maybe: "maybe",
    itsWho: "Who is it?", itsX: "It's {n}", taught: "Learnt: {n} ✓", newPerson: "New person…", noFace: "Couldn't find a face in the clip.",
    addPhoto: "Add picture", photoBusy: "Learning picture {i} of {n} …", photoDone: "{k} of {n} learnt", photoNone: "No clear face in the picture", photoPoor: "The face is too unclear to learn (turned, blurred or dark)",
    photoWhich: "Which face?", photoNoneOf: "None of them", photoBig: "The picture is too big (at most 10 MB)", photoBad: "The file couldn't be read as a picture",
    an: { title: "Animals", which: "Which animal?", notX: "Not {n}?", namePh: "Name, e.g. Felix", kinds: { cat: "Cat", dog: "Dog", other: "Other" },
          unknown: "Unknown animal", saved: "Saved: {n}", unset: "Set to unknown", pics: "{n} pictures", learnt: "Learnt pictures",
          none: "No animals yet. Tap an animal on a visit to give it a name.",
          addPh: "The animal's name", add: "Add picture", needName: "Write the animal's name first", busy: "Learning picture {i} of {n} …",
          done: "{k} of {n} learnt", noneIn: "No clear animal in the picture – try a closer one", wait: "The detection is busy – try again shortly" },
    drove: { sure: "{n} drove {c} at {t}", maybe: "Probably {n} drove {c} at {t}", title: "Who drove" },
    why: { height: "height", clothes: "clothes", habit: "habit", car: "car", look: "look" },
    wholeVisit: "Whole visit",
    tl: { title: "The day", home: "Home", out: "Out", seen: "Seen", none: "Nothing seen that day." },
    eufyOpen: "Eufy: {n} – which face?",
    addPersonVisit: "Add person", noFaceOpt: "No face", unknownShort: "Unknown",
    notX: "Not {n}?", pickFace: "Tap the face – then the name:", unknownBtn: "Unknown",
    correctTxt: "What was learnt about {n} from this visit is removed. Pick the right name.", corrected: "Corrected – not {n}",
    delPrintAsk: "Delete this picture? What was learnt from it is forgotten.",
    notFaces: "Corrected: not {n}", delNegAsk: "Undo this correction? The face may be recognised as this person again.",
    noFaceHere: "There's no clear face from this visit – the name is put on the visit, but the face isn't learnt.",
    namedOnly: "Set to {n} – the face couldn't be learnt from this visit",
    visitGone: "That visit is no longer there.", delVisit: "Delete visit", clipDeleted: "The clip has been deleted.",
    delVisitAsk: "Delete the whole visit – clip, picture and names? What was learnt about faces is kept.",
    delAll: "Delete all clips", delAllAsk: "Delete all clips and pictures ({x})? What was learnt about faces is kept.", freed: "{x} freed", noClip: "The clip wasn't fetched",
    today: "Today", yesterday: "Yesterday",
    household: "Household", livesHere: "Lives here", guestsH: "Guests", guestTag: "Guest", toGuests: "Move to guests", toHome: "Move to lives here",
    guestsNone: "No guests yet. Grandparents and friends can be moved here – then the system knows who lives here.",
    guestsTxt: "Guests are recognised like everyone else, but get no home/away, and their visit says \"Visit from …\".",
    movedGuest: "{n} moved to guests", movedHome: "{n} lives here now", addName: "Add a name", add: "Add", rename: "Rename", remove: "Delete", save: "Save", cancel: "Cancel",
    learnt: "{n} pictures learnt ({d} by day, {nt} at night)", nudgeFirst: "Tap \"It's …\" on a visit to teach the first picture", nudgeNight: "Teach 1 picture at night – the cameras see in black and white then",
    nudgeMore: "Teach a few more pictures for better recognition", noPeople: "Type your household's names, so notifications can ask \"Who is it?\"",
    howTeach: "You teach faces by tapping a name on a visit with an unknown person – here or in the notification on your phone.",
    confirmRemove: "Delete {n}? What was learnt about them is forgotten.",
    noCars: "No saved cars. When a new car is seen, the notification asks whether to save it.", lookup: "Look up again", carsOff: "Number plates are off.",
    s: {
      notify: "Notifications", phones: "Send to", noPhones: "No phones with the Home Assistant app found.",
      kinds: "Notify me about", kind: { person: "A person", car: "A car", animal: "An animal", ring: "Someone rings", package: "Packages" },
      noPackages: "None of your cameras can see packages",
      skipKnown: "No notification when it's only someone who lives here",
      unknownPet: "Notify about unknown animals", unknownPetTxt: "An animal you haven't named sends a notification",
      quick: "Quick responses", quickTxt: "When someone rings, the notification gets up to 3 buttons – tap one and the doorbell says it. Eufy's own replies are recorded in English; record your own under Quick replies in the Eufy app and they show up here.", quickMax: "At most 3 quick responses", quickOff: "None (off)",
      lvl: { title: "Recognition", low: "Light", normal: "Normal", high: "High", custom: "Custom", rec: "recommended",
        txt: { low: "For a small machine (Raspberry Pi 4, HA Green): faces, colours and light body and clothes.", normal: "For an ordinary mini PC: strong body and clothes too – knows people from behind.",
          high: "For a strong machine: more frames per clip too – the best recognition.", custom: "You picked the parts yourself under Advanced." },
        heavy: "May make your machine slow – it skips the heavy parts when it's busy.", adv: "Advanced",
        parts: { reid: ["Body and clothes", "Knows the same person from behind – \"probably\" at most."],
          bodyplus: ["Strong body and clothes", "A bigger model, only when the face is missing. Learns from visits with a sure name and can give a sure name itself."],
          allframes: ["More frames per clip", "Searches more frames for the face and keeps the clearest."] },
        cost: "Measured here: body and clothes {r} ms per clip.", costStrong: "Strong body and clothes {r} ms per person." },
      recog: "What the app does", clips: ["Fetch clips after motion", "The recording is fetched from the HomeBase – the camera isn't woken."],
      detect: ["Recognise people, cars and animals", "Fewer false notifications: leaves and shadows are left out."],
      faces: ["Recognise faces", "\"Mum at the front door\" instead of \"Person\". Only faces you teach it."],
      plates: ["Read number plates", "Asks once whether to save a new car – only saved cars are kept."],
      presence: ["Who is home", "From which way people pass the cameras."],
      presencePersons: ["Use for HA's people", "Home Assistant's people follow camera and phone together. Turn off to give them their own trackers back."],
      neededBy: "Used by: {x}", lockedBy: "{a} stay on because {x} use them.", turnsOn: "Also turns on {x}",
      cams: "Cameras", alwaysLive: "Always live", alwaysLiveTxt: "Only for mains cameras – a battery would be emptied.",
      role: "Watches", roles: { door: "The door", outside_in: "Outside (coming home towards it)", outside_out: "Outside (going out towards it)", none: "Not used" },
      keep: "Keep clips for", hours: "{n} hours", maxMb: "At most", adv: "Advanced", frigate: "Frigate", compreface: "CompreFace",
      guide: "Run the guide again", keyTitle: "Car lookup key", keyHint: "Make, model and colour of saved cars. A free key at", keyPh: "Paste the key",
      keyOk: "The key works", keyBad: "Wrong key", log: ["Log level", "Debug also writes why things happen in the app's log (live, clips that weren't found). Normally Info."], rtsp: ["Share the cameras with Frigate", "Mains cameras live, battery cameras as a clip after each visit."],
    },
    names: { clips: "Fetch clips", detect: "Recognise people, cars and animals", faces: "Recognise faces", plates: "Read number plates", presence: "Who is home", presence_persons: "Use for HA's people" },
    st: {
      conn: "Connection", connOk: "Connected to Eufy", connBad: "Not connected to Eufy", stationOk: "{n}: answering", stationBad: "{n}: not answering – trying again",
      use: "The app's use", cpu: "Processor", ram: "Memory", disk: "Space left", clips: "Clips",
      problems: "Recent problems", noProblems: "No problems.", missing: "Missing",
      p: { station_down: "The HomeBase didn't answer for half an hour", station_recovering: "The connection to the HomeBase was restored", code: "Eufy asked for a code",
           captcha: "Eufy asked for a picture code", clip_failed: "A clip couldn't be fetched", clip_missing: "There was no clip on the HomeBase" },
      m: { login: "The app isn't logged in to Eufy – fill in the login under the app's Configuration.", code: "Eufy is waiting for a code – type it below.",
           no_phone: "Pick a phone under Settings, or no notifications come.", no_names: "Type your household's names under People to teach faces.",
           faces_need_detect: "Turn on \"Recognise people, cars and animals\" to recognise faces.", compreface_missing: "CompreFace is chosen but not connected – see Settings → Advanced.",
           plate_key: "Enter a car lookup key to see make and model." },
      version: "Version",
    },
    code: "Code from Eufy", sendCode: "Send", codeHelp: "Eufy has sent a code to the account's e-mail.",
    g: {
      title: "Get started", next: "Next", back: "Back", skip: "Skip", done: "Done",
      login: "Connection to Eufy", loginOk: "The app is logged in to Eufy, and {n} cameras were found.", loginWait: "The app isn't logged in yet. Fill in the Eufy login under the app's Configuration in Home Assistant, and come back.",
      phones: "Where should notifications go?", names: "Who lives here?", namesTxt: "The names are used when a notification asks \"Who is it?\". You can always change them.",
      features: "What would you like?", featuresTxt: "Suggestions for your cameras – change them any time.",
      summary: "Ready!", summaryTxt: "This is how it's set up:", sumPhones: "Notifications to: {x}", sumNone: "No notifications", sumNames: "Household: {x}",
    },
    f: {
      intro: "Frigate is a separate program that records and recognises. EufyNest can share the cameras with it.",
      missing: "Frigate isn't found. You don't need it – EufyNest recognises people, cars, animals and faces itself.",
      install: "Install Frigate", found: "Frigate is found.", foundNoApi: "Frigate is found, but its settings can't be changed from here. Copy the text and paste it into Frigate's config.yml (Frigate → Settings → Configuration).",
      rtspOff: "Turn on \"Share the cameras with Frigate\" first.", perCam: "How the cameras are shared:", modeLive: "Live all the time, recorded in Frigate",
      modeReplay: "The clip is played after each visit (20–40 s late) – the battery is spared", auto: "Add to Frigate automatically",
      preview: "This changes in Frigate's settings:", confirm: "Yes, add it and restart Frigate", copied: "Copied", copy: "Copy",
      added: "Added. Frigate is restarting. The old setup is kept.", undo: "Undo", undone: "The old setup is back.",
    },
    c: {
      honest: "EufyNest's own face recognition is usually enough. CompreFace is a separate program that needs 2–4 GB of memory.",
      missing: "CompreFace isn't found.", install: "Help installing it", found: "CompreFace is found at {u}.",
      connect: "Connect", email: "CompreFace e-mail", password: "CompreFace password", once: "Used only now – not kept.",
      orKey: "Or paste a recognition key", key: "Key", connected: "CompreFace is connected.",
      copyTaught: "People you already taught can't be moved: EufyNest keeps only prints, not pictures. What you teach from now on is learnt in both.",
    },
    cs: {
      open: "Camera settings", person: "Last recognised person (Eufy)", noPerson: "None yet", lastEvent: "Last event",
      none: "None yet", info: "Details", switches: "On and off", choices: "Choices", temperature: "Battery temperature", rssi: "Wi-Fi (dBm)",
      battery: "Battery", signal: "Signal", charging: "Charging", saved: "Saved", reboot: "Reboot HomeBase", rebootAsk: "Reboot the HomeBase? The cameras are gone for a few minutes.",
      alarmOff: "Stop the alarm", done: "Sent", wakes: "A change is sent to the camera – a battery camera is woken once.",
      kinds: { motion: "Motion", person: "Person", ring: "Rang", pet: "Animal", vehicle: "Vehicle" },
    },
    bd: { btn: "Boundary", tip: "Draw a boundary at the end of the drive for fewer mistakes", tipGo: "Draw boundary", tipNo: "Not now", lines: "{n} lines", line1: "1 line", none: "No lines" },
    err: { no_ha: "Home Assistant isn't connected to the app right now.", needed: "Can't be turned off: it's used by {x}", failed: "That didn't work: {x}" },
    ago: { s: "just now", m: "{n} min ago", h: "{n} h ago", d: "{n} d ago" },
  },
};

const ICONS = {
  cams: '<path d="M4 7h11a2 2 0 0 1 2 2v1.5l3.5-2.5v8l-3.5-2.5V15a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z"/>',
  visits: '<path d="M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9zm0 4v5l3.5 2"/>',
  people: '<path d="M9 11a4 4 0 1 0-4-4 4 4 0 0 0 4 4zm7 1a3 3 0 1 0-3-3M2 20c0-3.3 3.1-6 7-6s7 2.7 7 6M16 14c3 .3 6 2.4 6 6"/>',
  cars: '<path d="M5 16h14l-1.5-6.5A2 2 0 0 0 15.6 8H8.4a2 2 0 0 0-1.9 1.5zM4 16v3m16-3v3M7.5 16.5h0m9 0h0"/>',
  settings: '<path d="M12 9a3 3 0 1 0 3 3 3 3 0 0 0-3-3zm8 3-2-.6-.6-1.5 1-1.8-1.5-1.5-1.8 1-1.5-.6L13 4h-2l-.6 2-1.5.6-1.8-1L5.6 7.1l1 1.8-.6 1.5L4 11v2l2 .6.6 1.5-1 1.8 1.5 1.5 1.8-1 1.5.6.6 2h2l.6-2 1.5-.6 1.8 1 1.5-1.5-1-1.8.6-1.5 2-.6z"/>',
  status: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
};

let S = null;          // the add-on's state
let tab = "cams";
let filter = "all";
let query = "";  // the Visits page's search
let lang = "en";
let t = T.en;
let guideStep = 0;
let guideOpen = false;
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const OK = '<svg class="ic ok" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const NO = '<svg class="ic no" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>';
const WAIT = '<svg class="ic wait" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-dasharray="4 4"/></svg>';
const ARROW = '<svg class="ic arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13m-5-5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const fmt = (s, o) => String(s).replace(/\{(\w+)\}/g, (_m, k) => esc(o[k]));

/* Home Assistant's own language and dark mode (the page is opened inside Home Assistant, same origin) */
function haLook() {
  let hass = null;
  try { hass = window.parent && window.parent.document.querySelector("home-assistant").hass; } catch (_e) { hass = null; }
  const l = (hass && hass.language) || (S && S.lang) || navigator.language || "en";
  lang = /^da|^nb|^no/.test(l) ? "da" : "en";
  if (new URLSearchParams(location.search).get("lang")) lang = new URLSearchParams(location.search).get("lang") === "da" ? "da" : "en";
  t = T[lang];
  if (document.documentElement.lang !== lang) document.documentElement.lang = lang;
  let dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  if (hass && hass.themes && typeof hass.themes.darkMode === "boolean") dark = hass.themes.darkMode;
  const q = new URLSearchParams(location.search).get("theme");
  if (q) dark = q === "dark";
  if (document.documentElement.classList.contains("dark") !== dark) document.documentElement.classList.toggle("dark", dark);
}

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || r.status), body);
  return body;
}

function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, 3200);
}

function errText(e) {
  if (e.code === "needed" && e.blocked) return fmt(t.err.needed, { x: Object.values(e.blocked).flat().map((k) => t.names[k] || k).join(", ") });
  if (e.code === "no_ha") return t.err.no_ha;
  if (e.code === "no_face" || e.message === "no_face") return t.noFace;
  return fmt(t.err.failed, { x: e.message || e });
}

async function load() {
  try { S = await api("api/state"); } catch (_e) { return; }
  haLook();
  if (!S.settings.guide_done && !guideOpen && !load.shownGuide && !askedVisit()) { load.shownGuide = true; openGuide(); }
  render();
  route();
}

async function setSettings(changes) {
  try {
    const r = await api("api/settings", { method: "PUT", body: JSON.stringify(changes) });
    S = r.state;
    render();
    return true;
  } catch (e) {
    toast(errText(e));
    render();
    return false;
  }
}

async function act(action, args) {
  try {
    const r = await api("api/action", { method: "POST", body: JSON.stringify({ action, args }) });
    S = r.state;
    render();
    return r;
  } catch (e) {
    toast(errText(e));
    return null;
  }
}

function ago(ms) {
  if (!ms) return "";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return t.ago.s;
  if (s < 3600) return fmt(t.ago.m, { n: Math.round(s / 60) });
  if (s < 86400) return fmt(t.ago.h, { n: Math.round(s / 3600) });
  return fmt(t.ago.d, { n: Math.round(s / 86400) });
}

function clock(ms) {
  const d = new Date(ms), today = new Date();
  const day = d.toDateString() === today.toDateString() ? t.today
    : d.toDateString() === new Date(Date.now() - 864e5).toDateString() ? t.yesterday : d.toLocaleDateString(lang === "da" ? "da-DK" : "en-GB", { day: "numeric", month: "short" });
  return `${day} ${d.toLocaleTimeString(lang === "da" ? "da-DK" : "en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

/* ---------- pages ---------- */

function camChips(c) {
  const out = [];
  if (c.power === "mains") out.push(`<span class="chip">⚡ ${t.mains}</span>`);
  else if (c.battery != null) out.push(`<span class="chip ${c.battery <= 20 ? "low" : ""}">${c.solar ? `☀ ${t.solar}` : t.battery} ${c.battery}%${c.charging ? ` · ${t.charging}` : ""}</span>`);
  if (c.signal != null && c.signal <= 1) out.push(`<span class="chip">${t.signal[c.signal]}</span>`);
  return out.join("");
}

/* The boundary line (Grænse) made easy to find: a button on each camera's tile, a "Hjemme/ude" section in Indstillinger
 * and, once, a tip when home/away is on and no camera has a line yet. */
const BD_TIP = "eufynest.bdtip";
function bdTipShown() {
  try { if (localStorage.getItem(BD_TIP)) return false; } catch (_e) { /* private mode: shown */ }
  return !!S.settings.presence && S.cameras.length > 0 && !(S.lines || []).length;
}
/** The camera a first line most likely belongs on: one watching outside, else the first. */
function bdFirstCam() {
  return (S.cameras.find((c) => /^outside/.test((S.roles || {})[c.sn] || "")) || S.cameras[0]).sn;
}
function bdTip() {
  if (!bdTipShown()) return "";
  return `<div class="card bdtip">${BD_ICON}
    <div class="grow"><b>${t.bd.tip}</b><div class="actions"><button class="primary" data-bdkind="home" data-bdsn="${esc(bdFirstCam())}">${t.bd.tipGo}</button><button data-bdtipno>${t.bd.tipNo}</button></div></div></div>`;
}

function pageCams() {
  if (!S.cameras.length) return `<div class="empty">${t.noCams}</div>`;
  const bdBtn = !!S.settings.presence;
  const mine = (c) => (S.lines || []).filter((l) => l.sn === c.sn);
  const lit = (c) => mine(c).some((l) => l.enabled);
  return `${bdTip()}<div class="grid">${S.cameras.map((c) => `<div class="camwrap ${bdBtn || mine(c).length ? "hasbd" : ""}">
    <button class="cam ${c.online ? "" : "off"}" data-live="${esc(c.sn)}" aria-label="${esc(c.name)} – ${t.live}">
      <img alt="" loading="lazy" src="api/snapshot/${esc(c.sn)}.jpg?t=${c.snapshot_at || 0}" onerror="this.style.visibility='hidden'">
      <div class="chips">${camChips(c)}</div>
      ${c.online ? "" : `<div class="offtxt">${c.low_offline ? t.lowOff : t.offline}</div>`}
      <div class="name">${esc(c.name)}<div class="small" style="color:#ddd;font-weight:500">${c.snapshot_at ? ago(c.snapshot_at) : ""}</div></div>
    </button>
    ${bdBtn || mine(c).length ? `<button class="bdtile ${lit(c) ? "set" : ""}" data-bd="${esc(c.sn)}" aria-label="${t.bd.btn} – ${esc(c.name)}">${BD_ICON}<span>${t.bd.btn}</span></button>` : ""}</div>`).join("")}</div>`;
}
const BD_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 15c3-4 6-6 9-6s6 2 9 6" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg>`;

function visitWho(v) {
  const people = v.people;
  const labels = new Set(v.labels || []);
  if ((v.kinds || []).includes("person")) labels.add("person");
  const tags = [];
  // Eufy named someone but not which face: "Eufy: Bo – hvilket ansigt?" (the faces stay open)
  const open = (people || []).filter((p) => p.name && p.open);
  for (const p of open) tags.push(`<span class="tag warn">${esc(fmt(t.eufyOpen, { n: p.name })).replace(/&amp;/g, "&")}</span>`);
  if (open.length) return visitWho({ ...v, people: people.filter((p) => !p.open), _openTags: tags });
  if (v._openTags) tags.push(...v._openTags);
  const sureNames = [...new Set((people || []).filter((p) => p.name && !p.maybe).map((p) => p.name))];
  // which face got which name: a small round picture of that face in the name's chip
  const fi = (n) => (v.face_names || []).indexOf(n);
  const face = (n) => (fi(n) >= 0 ? `<img class="chipface" alt="" src="api/face/${esc(v.id)}.jpg?i=${fi(n)}">` : "");
  // guests (they don't live here): "Besøg af Mormor" - those who live here by their names, as always
  const G = guestsOf(S.settings);
  const guestChip = (names) => `<span class="tag guest">${names.map(face).join("")}${esc(visitFrom(names, lang))}</span>`;
  if (sureNames.length > 1) {
    // several people: "Anna og Bo", "Anna, Bo og Cy" - their faces before the names
    const home = sureNames.filter((n) => !G.has(n)), gst = sureNames.filter((n) => G.has(n));
    if (home.length) tags.push(`<span class="tag">${home.map(face).join("")}${esc(joinNames(home))}</span>`);
    if (gst.length) tags.push(guestChip(gst));
    for (const p of people.filter((x) => !x.name || x.maybe)) tags.push(p.name ? `<span class="tag warn">${p.source === "hints" ? t.likely : t.maybe} ${esc(p.name)}${whyText(p)}</span>` : `<span class="tag warn">${t.unknown}</span>`);
  } else if (people && people.length) {
    for (const p of people) tags.push(p.name && !p.maybe && G.has(p.name) ? guestChip([p.name]) : p.name ? `<span class="tag ${p.maybe ? "warn" : ""}">${p.maybe ? "" : face(p.name)}${p.maybe ? `${p.source === "hints" ? t.likely : t.maybe} ` : ""}${esc(p.name)}${p.voice ? ' <span class="vcmic" title="🎤">🎤</span>' : ""}${whyText(p)}</span>` : `<span class="tag warn">${t.unknown}</span>`);
  } else if (labels.has("person")) tags.push(`<span class="tag">${t.person}</span>`);
  for (const c of v.cars || []) tags.push(`<span class="tag">${c.name ? esc(c.name) : !c.plate ? `${t.carUnknown}${c.colour && t.colours[c.colour] ? ` (${t.colours[c.colour]})` : ""}` : t.car}</span>`);
  if (labels.has("car") && !(v.cars || []).length) tags.push(`<span class="tag">${t.car}</span>`);
  if (labels.has("bicycle")) tags.push(`<span class="tag">${t.bicycle}</span>`);
  if (labels.has("motorcycle")) tags.push(`<span class="tag">${t.motorcycle}</span>`);
  // the household's animals by name ("Felix"); an unknown one stays "Dyr"
  const pets = (v.animals || []).filter((x) => x.name);
  for (const x of pets) tags.push(`<span class="tag ${x.maybe ? "warn" : ""}">${x.kind === "dog" ? "🐕" : x.kind === "cat" ? "🐈" : "🐾"} ${x.maybe ? `${t.maybe} ` : ""}${esc(x.name)}</span>`);
  if (labels.has("animal") && (!pets.length || (v.animals || []).some((x) => !x.name))) tags.push(`<span class="tag">${t.animal}</span>`);
  if (v.rang) tags.push(`<span class="tag">🔔 ${t.rang}</span>`);
  if ((v.kinds || []).includes("package_delivered")) tags.push(`<span class="tag">📦 ${t.pkgDelivered}</span>`);
  if ((v.kinds || []).includes("package_taken")) tags.push(`<span class="tag warn">📦 ${t.pkgTaken}</span>`);
  if ((v.kinds || []).includes("package_stranded")) tags.push(`<span class="tag">📦 ${t.pkgStranded}</span>`);
  if (!tags.length) tags.push(`<span class="tag">${t.motion}</span>`);
  return tags.join("");
}

/** "Bo kørte Familiebilen 08.12" / "Sandsynligvis Bo kørte …" */
function droveText(d) {
  const car = ((S.cars || []).find((c) => c.plate === d.plate) || {}).name || prettyPlate(d.plate);
  const who = joinNames(d.names || []);
  return fmt(d.maybe ? t.drove.maybe : t.drove.sure, { n: who, c: car, t: hhmm(typeof d.at === "number" ? d.at : Date.parse(d.at)) }).replace(/&amp;/g, "&");
}

/** A guess's reasons: " (tøj, højde)" */
function whyText(p) {
  const w = (p && p.source === "hints" && p.maybe ? p.why || [] : []).map((x) => t.why[x]).filter(Boolean);
  return w.length ? ` <span class="why">(${w.join(", ")})</span>` : "";
}

const prettyPlate = (p) => { const m = /^([A-Z]{2})(\d{2})(\d{3})$/.exec(String(p || "")); return m ? `${m[1]} ${m[2]} ${m[3]}` : (p || ""); };
function carLabel(c) { return c.name || (c.plate ? prettyPlate(c.plate) : t.carUnknown); }

/** A visit's car read wrong: what was read (to fix by hand), or one of the saved cars. */
function openPlateFix(vid, i) {
  const v = S.visits.find((x) => x.id === vid);
  const c = v && (v.cars || [])[i];
  if (!c) return;
  $("#sheet").innerHTML = `<div class="panel"><h3>${t.fixPlate}</h3><p class="muted small">${t.fixPlateTxt}</p>
    <div class="row"><input id="platefix" type="text" autocapitalize="characters" autocomplete="off" maxlength="12" value="${esc(prettyPlate(c.plate || ""))}">
      <button class="primary" id="saveplatefix" data-vid="${esc(vid)}" data-i="${i}">${t.save}</button></div>
    ${(S.cars || []).length ? `<h2>${t.savedCars}</h2><div class="names">${S.cars.map((sc) => `<button class="big" data-pickcar="${esc(sc.plate)}" data-vid="${esc(vid)}" data-i="${i}">${esc(sc.name)}<span class="muted small" style="display:block">${esc(prettyPlate(sc.plate))}</span></button>`).join("")}</div>` : ""}
    <div class="actions"><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

async function fixVisitPlate(vid, i, to) {
  const r = await act("visit_plate", { visit: vid, index: i, to });
  if (r) { toast(r.result && r.result.saved ? fmt(t.plateIsCar, { n: r.result.name }).replace(/&amp;/g, "&") : t.plateFixed); openVisit(vid); }
}

/** "Slå op igen": what the car lookup said, in words. */
function lookupText(r, plate) {
  const pretty = (p) => { const m = /^([A-Z]{2})(\d{2})(\d{3})$/.exec(String(p || "")); return m ? `${m[1]} ${m[2]} ${m[3]}` : p; };
  const what = [r.colour, r.make, r.model].filter(Boolean).join(" ");
  const L = t.lookup2;
  switch (r.reason) {
    case "ok": return fmt(L.ok, { w: `${what}${r.year ? ` (${r.year})` : ""}` }).replace(/&amp;/g, "&");
    case "no_key": return L.no_key;
    case "not_found": return fmt(L.not_found, { p: pretty(r.plate || plate) }).replace(/&amp;/g, "&");
    case "bad_key": return L.bad_key;
    case "no_answer": return fmt(L.no_answer, { p: (PLATE_KEYS[String(S.country || "").toUpperCase()] || [0, "RDW"])[1] }).replace(/&amp;/g, "&");
    case "no_lookup_country": return L.no_country;
    default: return L.done;
  }
}

/** ["Anna", "Bo", "Cy"] -> "Anna, Bo og Cy" ("and" in English). */
function joinNames(list) {
  if (list.length <= 1) return list.join("");
  return `${list.slice(0, -1).join(", ")} ${t.and} ${list[list.length - 1]}`;
}

const hasPackage = (v) => (v.kinds || []).some((k) => k.startsWith("package_"));
function visitMatches(v) {
  if (filter === "unknown") return isUnknown(v);
  if (filter === "packages") return hasPackage(v);
  const labels = new Set(v.labels || []);
  if ((v.kinds || []).includes("person")) labels.add("person");
  if (filter === "people") return labels.has("person");
  if (filter === "cars") return labels.has("car") || (v.cars || []).length;
  if (filter === "animals") return labels.has("animal");
  if (filter === "rang") return v.rang;
  return true;
}

/** Someone there nobody named yet (an unknown or "maybe" face, or Eufy's person without a face read). */
function isUnknown(v) {
  return (v.people || []).some((p) => !p.name || p.maybe || p.open)
    || (!(v.people || []).length && ((v.kinds || []).includes("person") || (v.labels || []).includes("person") || v.rang));
}

function dayLabel(ms) {
  const d = new Date(ms), today = new Date();
  if (d.toDateString() === today.toDateString()) return t.today;
  if (d.toDateString() === new Date(Date.now() - 864e5).toDateString()) return t.yesterday;
  const s = d.toLocaleDateString(lang === "da" ? "da-DK" : "en-GB", { weekday: "long", day: "numeric", month: "long" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const hhmm = (ms) => new Date(ms).toLocaleTimeString(lang === "da" ? "da-DK" : "en-GB", { hour: "2-digit", minute: "2-digit" });

/** One visit as a compact row: its picture (▶ and the number of clips), the time, who, the cameras. */
function visitRow(v) {
  const clips = (v.clips || []).length;
  const who = isUnknown(v) && (v.teachable || S.settings.faces) ? `<button class="whochip" data-who="${esc(v.id)}">${t.itsWho}</button>` : "";
  return `<div class="vrow" data-key="${esc(v.id)}" data-visitrow="${esc(v.id)}" role="button" tabindex="0">
    <div class="vthumb">${v.picture_ready ? `<img alt="" loading="lazy" src="api/visit/${esc(v.id)}.jpg">` : `<span class="noimg"></span>`}
      ${clips ? `<span class="play"><i></i></span>` : ""}${clips > 1 ? `<span class="nclips">${clips}</span>` : ""}</div>
    <div class="vbody"><div class="vtop"><b>${hhmm(v.start)}</b><span class="chips">${visitWho(v)}</span></div>
      <div class="vpath">${(v.cameras || []).map((c) => esc(c.name)).join(ARROW)}</div>${who}</div></div>`;
}

function pageVisits() {
  const f = [["all", t.all], ["unknown", t.fUnknown], ["people", t.fPeople], ["cars", t.fCars], ["animals", t.fAnimals], ["rang", t.fRang],
    ...(S.visits.some(hasPackage) ? [["packages", t.fPackages]] : [])];  // (packages: only once there is a package visit)
  const terms = searchTerms(query);
  const list = S.visits.filter(visitMatches).filter((v) => !terms.length || visitMatchesSearch(v, terms, { cars: S.cars || [], guests: [...guestsOf(S.settings)] }))
    .sort((a, b) => (b.start || 0) - (a.start || 0));  // (newest first - each day once)
  const days = [];
  for (const v of list) {
    const key = new Date(v.start).toDateString();
    if (!days.length || days[days.length - 1].key !== key) days.push({ key, label: dayLabel(v.start), items: [] });
    days[days.length - 1].items.push(v);
  }
  return `${S.post ? `<div class="postline">📮 ${esc(S.post)}</div>` : ""}<div class="searchbox"><input id="vsearch" type="search" autocomplete="off" placeholder="${t.searchPh}" value="${esc(query)}"></div>
    <div class="filters">${f.map(([k, l]) => `<button class="${filter === k ? "on" : ""}" data-filter="${k}">${l}</button>`).join("")}</div>
    ${days.length ? `<div class="vdays">${days.map((d) => `<section class="vday" data-key="${esc(d.key)}"><h2>${esc(d.label)}</h2>
      <div class="vlist">${d.items.map(visitRow).join("")}</div></section>`).join("")}</div>` : `<div class="empty">${terms.length ? t.noMatch : t.noVisits}</div>`}`;
}

/** A visit's sheet: ONE player (a button per clip/camera to switch), the time, the cameras, who - and what can be done. */
function openVisit(vid, clipIndex = null) {
  const v = S.visits.find((x) => x.id === vid);
  if (!v) { toast(t.visitGone); return; }
  const clips = v.clips || [];
  const camName = (sn) => ((v.cameras || []).find((c) => c.sn === sn) || {}).name || "";
  // clips from two or more cameras: "Hele besøget" first - one video of them all, in time order
  const multi = new Set(clips.map((c) => c.sn)).size >= 2;
  const all = multi && clipIndex === "all";
  const i = all ? 0 : Math.min(Number(clipIndex) || 0, Math.max(0, clips.length - 1));
  const poster = v.picture_ready ? ` poster="api/visit/${esc(v.id)}.jpg"` : "";
  const src = all ? `api/visitclip/${esc(v.id)}.mp4` : clips.length ? `api/clip/${esc(clips[i].id)}.mp4` : "";
  const media = clips.length ? `<video id="vplayer" controls playsinline preload="metadata"${poster} src="${src}"></video>`
    : v.picture_ready ? `<img class="vpic" alt="" src="api/visit/${esc(v.id)}.jpg">` : "";
  const seg = clips.length > 1 ? `<div class="seg">${multi ? `<button class="${all ? "on" : ""}" data-vclip="all" data-vid="${esc(v.id)}">${t.wholeVisit}</button>` : ""}${clips.map((c, k) => `<button class="${!all && k === i ? "on" : ""}" data-vclip="${k}" data-vid="${esc(v.id)}">${esc(camName(c.sn) || `${t.clip} ${k + 1}`)}</button>`).join("")}</div>` : "";
  const sure = [...new Set((v.people || []).filter((p) => p.name && !p.maybe && !p.open).map((p) => p.name))];
  // every face found: its name (or "Ukendt") under it - tap it to name or correct that face
  const fnames = v.face_names || [];
  const facesRow = fnames.length ? `<div class="facerow">${fnames.map((n, k) => `<button class="vface" data-vface="${k}" data-vid="${esc(v.id)}" data-fname="${esc(n || "")}">
      <img alt="" src="api/face/${esc(v.id)}.jpg?i=${k}"><span class="${n ? "" : "unk"}">${n ? esc(n) : t.unknownShort}</span></button>`).join("")}</div>` : "";
  // the animals found: each with its name (or "Hvilket dyr?") - tap to name or correct it
  const pets = v.animals || [];
  const petsRow = pets.length ? `<div class="facerow">${pets.map((x, k) => `<button class="vface" data-vpet="${k}" data-vid="${esc(v.id)}" data-pname="${esc(x.name || "")}">
      <img alt="" src="api/animal/${esc(v.id)}.jpg?i=${k}"><span class="${x.name && !x.maybe ? "" : "unk"}">${x.name ? esc(x.name) : t.an.which}</span></button>`).join("")}</div>` : "";
  // several persons in one frame (and the animals beside them), a coloured frame round each: a person or an animal of the
  // household per colour (a person's own height and clothes learnt; an animal leaves the persons and is learnt as that animal)
  const g = v.group;
  const household = S.settings.household || [];
  const petNames = (S.animals || []).map((a) => a.name);
  const groupOpts = (n, kind) => {
    const isPet = n && kind === "animal";
    const ppl = [...new Set([...household, ...(n && !isPet ? [n] : [])])], pets = [...new Set([...petNames, ...(isPet ? [n] : [])])];
    const opt = (x, k) => `<option value="${k}:${esc(x)}" ${x === n && (k === "a") === !!isPet ? "selected" : ""}>${k === "a" ? "🐾 " : ""}${esc(x)}</option>`;
    return `<option value="">${t.grp.pick}</option>${ppl.length ? `<optgroup label="${t.grp.people}">${ppl.map((x) => opt(x, "p")).join("")}</optgroup>` : ""}`
      + `${pets.length ? `<optgroup label="${t.grp.animals}">${pets.map((x) => opt(x, "a")).join("")}</optgroup>` : ""}${n ? `<option value="-">${t.grp.undo}</option>` : ""}`;
  };
  const gkinds = (g && g.kinds) || [];
  const groupRow = g && g.n >= 2 ? `<div class="vgroup"><b>${t.grp.title}</b><img class="vpic" alt="" src="api/group/${esc(v.id)}.jpg">
    ${g.names.map((n, k) => `<div class="row"><span style="white-space:nowrap">${t.grp.colours[k]}${!n && gkinds[k] === "animal" ? ` <span class="muted small">🐾 ${t.grp.seenAnimal}</span>` : ""}</span><select data-grpname="${k}" data-vid="${esc(v.id)}">
      ${groupOpts(n, gkinds[k])}</select></div>`).join("")}</div>` : "";
  const acts = [isUnknown(v) && (v.teachable || S.settings.faces) ? `<button class="primary" data-who="${esc(v.id)}">${t.itsWho}</button>` : "",
    `<button data-addperson="${esc(v.id)}">${t.addPersonVisit}</button>`,
    ...sure.map((nm) => `<button data-notname="${esc(v.id)}" data-name="${esc(nm)}">${fmt(t.notX, { n: nm })}</button>`),
    clips.length || v.picture_ready ? `<button class="danger" data-delvisit="${esc(v.id)}">${t.delVisitSheet}</button>` : ""].join("");
  $("#sheet").innerHTML = `<div class="panel vsheet">${media}${seg}${facesRow}${petsRow}${groupRow}
    <div class="vmeta"><b>${dayLabel(v.start)} ${hhmm(v.start)}</b><div class="muted vpath">${(v.cameras || []).map((c) => esc(c.name)).join(ARROW)}</div>
      <div class="chips" style="margin-top:6px">${visitWho(v)}</div>${v.deleted ? `<div class="muted small">${t.clipDeleted}</div>` : ""}
      ${v.drove ? `<div class="drove">🔑 ${esc(droveText(v.drove))}</div>` : ""}
      ${typeof bdVisitLines === "function" ? bdVisitLines(v) : ""}
      ${(v.cars || []).length ? `<div class="carbtns">${v.cars.map((c, k) => `<button data-vcar="${k}" data-vid="${esc(v.id)}">${esc(carLabel(c))} · ${t.fixPlate}</button>`).join("")}</div>` : ""}</div>
    ${acts ? `<div class="actions">${acts}</div>` : ""}<div class="actions"><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

/** "Hvilket dyr?" (or "Ikke Felix?"): the animal's picture, the known animals, a new name with its kind. */
function openAnimal(vid, i, current) {
  const known = S.animals || [];
  $("#sheet").innerHTML = `<div class="panel"><h3>${current ? fmt(t.an.notX, { n: current }) : t.an.which}</h3>
    <img class="face" alt="" src="api/animal/${esc(vid)}.jpg?i=${i}" style="width:120px;height:120px;border-radius:16px;object-fit:cover">
    ${known.filter((a) => a.name !== current).length ? `<div class="names">${known.filter((a) => a.name !== current).map((a) => `<button data-petname="${esc(a.name)}" data-vid="${esc(vid)}" data-i="${i}" data-from="${esc(current || "")}">${esc(a.name)}</button>`).join("")}</div>` : ""}
    <div class="row" style="margin-top:10px"><input id="petname" type="text" placeholder="${t.an.namePh}" autocomplete="off" maxlength="40">
      <select id="petkind" style="width:auto">${["cat", "dog", "other"].map((k) => `<option value="${k}">${t.an.kinds[k]}</option>`).join("")}</select></div>
    <div class="actions"><button class="primary" id="petsave" data-vid="${esc(vid)}" data-i="${i}" data-from="${esc(current || "")}">${t.save}</button>
      ${current ? `<button data-petunknown="${esc(vid)}" data-i="${i}" data-from="${esc(current)}">${t.an.unknown}</button>` : ""}<button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

async function nameAnimal(vid, i, name, kind, from) {
  const r = from ? await act("correct_animal", { visit: vid, i, from, to: name, kind }) : await act("teach_animal", { visit: vid, i, name, kind });
  if (r) { toast(name ? fmt(t.an.saved, { n: name }) : t.an.unset); openVisit(vid); }
}

/** The "Dyr" section's sheet: the learnt pictures (× to delete), rename, remove. */
function openPet(name) {
  const a = (S.animals || []).find((x) => x.name === name);
  if (!a) return;
  $("#sheet").innerHTML = `<div class="panel"><h3 style="margin-bottom:2px">${esc(a.name)}</h3><div class="muted">${t.an.kinds[a.kind] || ""} · ${fmt(t.an.pics, { n: a.pictures })}</div>
    <h2>${t.an.learnt}</h2><div class="gallery">${a.thumbs.map((id) => `<span class="thumb"><img alt="" loading="lazy" src="api/animalpic/${esc(id)}.jpg"><button class="x" data-delpetpic="${esc(id)}" data-pname="${esc(a.name)}" aria-label="${t.remove}">×</button></span>`).join("")}</div>
    <div class="actions"><label class="btn upload">${t.an.add}<input type="file" accept="image/*" multiple data-petphoto="${esc(a.name)}" data-petkind="${esc(a.kind || "")}" hidden></label><button data-petrename="${esc(a.name)}">${t.rename}</button><button class="danger" data-petforget="${esc(a.name)}">${t.remove}</button><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

/* People: a card per person - their newest learnt face (or initial), presence, how well the face is known. */
function personStats(n) {
  const c = (S.people.taught || {})[n] || { total: (S.people.prints || {})[n] || 0, night: 0 };
  const total = c.total || 0, night = c.night || 0, day = Math.max(0, total - night);
  const nudge = !total ? t.nudgeFirst : !night ? t.nudgeNight : total < 5 ? t.nudgeMore : "";
  return { total, night, day, nudge, dayPct: Math.min(100, Math.round((day / 4) * 100)), nightPct: night ? 100 : 0 };
}

function presenceText(n) {
  const p = (S.presence || {})[n];
  if (!p || p.home === null || p.home === undefined) return "";
  // camera and phone together (the integration's tracker): what said it last, and when - "Hjemme · kamera 10.42", "Ude · telefon"
  if (p.source && t.presSrc[p.source]) {
    const at = p.since ? Date.parse(p.since) : NaN;
    return `${p.home ? t.home : t.away} · ${t.presSrc[p.source]}${Number.isFinite(at) ? ` ${hhmm(at)}` : ""}`;
  }
  if (!p.home) return t.away;
  return p.when ? fmt(t.homeSeen, { t: hhmm(Date.parse(p.when)), c: p.camera || "" }).replace(/&amp;/g, "&").replace(/ ved $| at $/, "") : t.home;
}

function avatar(n, big = false) {
  const face = ((S.people.gallery || {})[n] || []).find((g) => g.picture);
  return face ? `<span class="avatar${big ? " big" : ""}"><img alt="" src="api/learnt/${esc(face.id)}.jpg"></span>`
    : `<span class="avatar initial${big ? " big" : ""}">${esc((n || "?").charAt(0).toUpperCase())}</span>`;
}

/** A new name lives here or is a guest: "Bor her" (picked first) / "Gæst" - one choice for every place a name is added. */
let newKind = "home";
function kindSeg() {
  return `<div class="seg kindseg">${[["home", t.livesHere], ["guest", t.guestTag]].map(([k, l]) =>
    `<button class="${newKind === k ? "on" : ""}" data-newkind="${k}">${l}</button>`).join("")}</div>`;
}

function personCard(n, guest) {
  const st = personStats(n), pres = guest ? "" : presenceText(n);
  return `<div class="pcard${guest ? " guest" : ""}" data-key="${esc(n)}" data-person="${esc(n)}" role="button" tabindex="0">${avatar(n)}
    <b class="pname">${esc(n)}</b>${pres ? `<span class="pres ${((S.presence || {})[n] || {}).home ? "home" : ""}">${esc(pres)}</span>` : ""}
    <div class="known"><i class="d" style="width:${st.dayPct * 0.75}%"></i><i class="n" style="width:${st.nightPct * 0.25}%"></i></div>
    <span class="muted tiny">${fmt(t.learntShort, { n: st.total, nt: st.night })}</span>${st.nudge ? `<span class="nudge">${st.nudge}</span>` : ""}
    <button class="move" data-moveguest="${esc(n)}" data-guest="${guest ? "0" : "1"}">${guest ? t.toHome : t.toGuests}</button></div>`;
}

function pagePeople() {
  const names = S.settings.household || [];
  const { home, guests } = splitPeople(S.settings);
  return `<h2>${t.livesHere}${names.length ? ` <span class="muted small">${home.length}</span>` : ""}</h2>
    ${names.length ? home.length ? `<div class="pgrid">${home.map((n) => personCard(n, false)).join("")}</div>` : "" : `<div class="card muted">${t.noPeople}</div>`}
    ${names.length ? `<h2>${t.guestsH} <span class="muted small">${guests.length}</span></h2>
      ${guests.length ? `<div class="pgrid">${guests.map((n) => personCard(n, true)).join("")}</div><p class="muted small" style="margin:6px 4px 0">${t.guestsTxt}</p>`
        : `<p class="muted small" style="margin:0 4px">${t.guestsNone}</p>`}` : ""}
    <div class="card"><div class="row"><input id="newname" type="text" placeholder="${t.addName}" autocomplete="off" maxlength="40"><button class="primary" id="addname">${t.addPerson}</button></div>${kindSeg()}</div>
    <p class="muted small" style="margin:6px 4px">${t.howTeach}</p>
    <h2>${t.an.title}</h2>${(S.animals || []).length ? `<div class="pgrid">${S.animals.map((a) => `<div class="pcard" data-key="pet-${esc(a.name)}" data-pet="${esc(a.name)}" role="button" tabindex="0">
      ${a.thumbs[0] ? `<img class="avatar" alt="" src="api/animalpic/${esc(a.thumbs[0])}.jpg">` : `<span class="avatar">🐾</span>`}
      <b class="pname">${esc(a.name)}</b><span class="muted tiny">${t.an.kinds[a.kind] || ""} · ${fmt(t.an.pics, { n: a.pictures })}</span></div>`).join("")}</div>`
      : `<p class="muted small" style="margin:0 4px">${t.an.none}</p>`}
    <div class="card"><div class="row"><input id="newpet" type="text" placeholder="${t.an.addPh}" autocomplete="off" maxlength="40">
      <select id="newpetkind">${["dog", "cat", "other"].map((k) => `<option value="${k}">${t.an.kinds[k]}</option>`).join("")}</select>
      <label class="btn upload" style="white-space:nowrap">${t.an.add}<input type="file" accept="image/*" multiple data-petphoto="" hidden></label></div></div>`;
}

/**
 * A person's day: "Hjem 15.40 · Fordør", "Ud 18.20", "Set 21.00 · Baghave" - from the visits with their name and their
 * home/away changes (when home/away is on). A change within 3 minutes of a visit at the same time is one entry (it opens
 * the visit). dayOffset 0 = today, 1 = yesterday.
 */
function personTimeline(n, dayOffset = 0) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const from = start.getTime() - dayOffset * 864e5, to = from + 864e5;
  const visits = S.visits.filter((v) => v.start >= from && v.start < to && (v.people || []).some((p) => p.name === n && !p.maybe));
  const out = visits.map((v) => ({ at: v.start, kind: "seen", cam: ((v.cameras || [])[(v.cameras || []).length - 1] || {}).name, vid: v.id }));
  for (const c of (((S.presence || {})[n] || {}).changes || [])) {
    const at = Date.parse(c.when);
    if (!(at >= from && at < to)) continue;
    const near = out.find((e) => e.kind === "seen" && Math.abs(e.at - at) < 180e3);
    if (near) { near.kind = c.home ? "home" : "out"; near.cam = c.camera || near.cam; }
    else out.push({ at, kind: c.home ? "home" : "out", cam: c.camera || null, vid: null });
  }
  return out.sort((a, b) => a.at - b.at);
}

function timelineHtml(n, dayOffset) {
  const items = personTimeline(n, dayOffset);
  const L = t.tl;
  return `<div class="seg tlseg"><button class="${dayOffset === 0 ? "on" : ""}" data-tlday="0" data-pname="${esc(n)}">${t.today}</button>
      <button class="${dayOffset === 1 ? "on" : ""}" data-tlday="1" data-pname="${esc(n)}">${t.yesterday}</button></div>
    ${items.length ? `<div class="vlist tl">${items.map((e) => `<div class="tlrow ${e.vid ? "" : "novisit"}" ${e.vid ? `data-visitrow="${esc(e.vid)}" role="button" tabindex="0"` : ""}>
      <span class="tldot ${e.kind}"></span><b>${L[e.kind]}</b><span class="tltime">${hhmm(e.at)}</span>${e.cam ? `<span class="muted">· ${esc(e.cam)}</span>` : ""}</div>`).join("")}</div>`
      : `<p class="muted small">${L.none}</p>`}`;
}

/** A person's sheet: the learnt faces (× to delete), add a picture, rename/remove, their day, their last visits. */
let personDay = 0;
function openPerson(n) {
  const st = personStats(n), pres = presenceText(n);
  const gal = ((S.people.gallery || {})[n] || []).filter((g) => g.picture);
  const negs = ((S.people.negatives || {})[n] || []).filter((g) => g.picture);  // ("Ikke X?": × takes the correction back)
  const visits = S.visits.filter((v) => (v.people || []).some((p) => p.name === n && !p.maybe)).slice(0, 5);
  const guest = guestsOf(S.settings).has(n);
  $("#sheet").innerHTML = `<div class="panel"><div class="row" style="gap:14px">${avatar(n, true)}<div class="grow"><h3 style="margin:0">${esc(n)}</h3>
      ${pres && !guest ? `<div class="muted small">${esc(pres)}</div>` : ""}<div class="muted small">${fmt(t.learnt, { n: st.total, d: st.day, nt: st.night })}</div></div></div>
    <div class="seg kindseg">${[[false, t.livesHere], [true, t.guestTag]].map(([g, l]) =>
      `<button class="${guest === g ? "on" : ""}" data-moveguest="${esc(n)}" data-guest="${g ? "1" : "0"}" data-insheet="1">${l}</button>`).join("")}</div>
    ${st.nudge ? `<p class="nudge">${st.nudge}</p>` : ""}
    <h2>${t.learntFaces}</h2>${gal.length ? `<div class="gallery">${gal.map((g) => `<span class="thumb"><img alt="" loading="lazy" src="api/learnt/${esc(g.id)}.jpg"><button class="x" data-delprint="${esc(g.id)}" data-pname="${esc(n)}" aria-label="${t.remove}">×</button></span>`).join("")}</div>` : `<p class="muted small">${t.noFacesYet}</p>`}
    ${negs.length ? `<h2>${fmt(t.notFaces, { n })}</h2><div class="gallery">${negs.map((g) => `<span class="thumb"><img alt="" loading="lazy" src="api/learnt/${esc(g.id)}.jpg"><button class="x" data-delneg="${esc(g.id)}" data-pname="${esc(n)}" aria-label="${t.remove}">×</button></span>`).join("")}</div>` : ""}
    <div class="actions"><label class="btn upload">${t.addPhoto}<input type="file" accept="image/*" multiple data-photo="${esc(n)}" hidden></label>
      <button data-rename="${esc(n)}">${t.rename}</button><button class="danger" data-forget="${esc(n)}">${t.removePerson}</button></div>
    <h2>${t.tl.title}</h2><div id="tlbox">${timelineHtml(n, personDay)}</div>
    ${visits.length ? `<h2>${t.lastVisits}</h2><div class="vlist">${visits.map(visitRow).join("")}</div>` : ""}
    <div class="actions"><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

/** "hvid Tesla Model 3 Long Range (2021) · El" - the car in one line. */
function carLine(c) {
  const what = [c.colour ? String(c.colour).toLowerCase() : "", c.make, c.model, c.variant].filter(Boolean).join(" ");
  return `${what}${c.year ? ` (${c.year})` : ""}${c.fuel_type ? ` · ${c.fuel_type}` : ""}`;
}

function daysTo(iso) { const t0 = Date.parse(iso); return Number.isFinite(t0) ? Math.ceil((t0 - Date.now()) / 864e5) : null; }

function pageCars() {
  if (!S.settings.plates && !S.cars.length) return `<div class="empty">${t.carsOff}</div>`;
  const add = `<div class="actions" style="margin:0 0 10px"><button class="primary" data-addcar>${t.addCar}</button></div>`;
  if (!S.cars.length) return `${add}<div class="empty">${t.noCars}</div>`;
  return `${add}<div class="vlist">${S.cars.map((c) => {
    const due = c.next_inspection ? daysTo(c.next_inspection) : null;
    return `<div class="crow" data-key="${esc(c.plate)}" data-car="${esc(c.plate)}" role="button" tabindex="0">
      <div class="grow"><b>${esc(c.name)}</b><div class="muted small">${esc(carLine(c)) || esc(prettyPlate(c.plate))}</div></div>
      ${due !== null && due <= 60 ? `<span class="tag warn">${t.cv.soon}</span>` : ""}<span class="plate">${esc(prettyPlate(c.plate))}</span></div>`;
  }).join("")}</div>`;
}

/** A car's sheet: everything the lookup gave, the next inspection (a warning within 60 days), its buttons and last visits. */
function openCar(plate) {
  const c = (S.cars || []).find((x) => x.plate === plate);
  if (!c) return;
  const L = t.cv, row = (label, v) => (v === null || v === undefined || v === "" ? "" : `<div class="kv"><span>${label}</span><span>${esc(v)}</span></div>`);
  const date = (iso) => { if (!iso) return null; const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleDateString(lang === "da" ? "da-DK" : "en-GB", { day: "numeric", month: "short", year: "numeric" }) : iso; };
  const due = c.next_inspection ? daysTo(c.next_inspection) : null;
  const power = c.power_kw ? `${c.power_kw} kW${c.hp ? ` (${c.hp} ${L.hp})` : ""}` : null;
  const visits = S.visits.filter((v) => (v.cars || []).some((x) => x.plate === plate || (x.name && x.name === c.name))).slice(0, 5);
  $("#sheet").innerHTML = `<div class="panel"><h3 style="margin-bottom:2px">${esc(c.name)}</h3><div class="muted">${esc(carLine(c))}</div>
    <div class="plate big">${esc(prettyPlate(c.plate))}</div>
    ${c.next_inspection ? `<div class="inspect ${due !== null && due <= 60 ? "warn" : ""}">${L.nextInspection}: <b>${date(c.next_inspection)}</b>${due !== null && due <= 60 ? ` – ${fmt(L.inDays, { n: Math.max(0, due) })}` : ""}</div>` : ""}
    <div class="card" style="margin-top:10px">
      ${row(L.firstReg, date(c.first_registration))}${row(L.fuel, c.fuel_type)}${row(L.power, power)}${row(L.engine, c.engine_volume ? `${c.engine_volume} cm³` : null)}
      ${row(L.body, c.body)}${row(L.doors, c.doors)}${row(L.seats, c.seats)}${row(L.ownWeight, c.own_weight ? `${c.own_weight} kg` : null)}
      ${row(L.totalWeight, c.total_weight ? `${c.total_weight} kg` : null)}${row(L.towbar, c.coupling === true ? L.yes : c.coupling === false ? L.no : null)}
      ${row(L.lastInspection, c.inspection_date ? `${date(c.inspection_date)}${c.inspection_result ? ` · ${c.inspection_result}` : ""}` : null)}
      ${row(L.mileage, c.inspection_mileage ? `${Number(c.inspection_mileage).toLocaleString(lang === "da" ? "da-DK" : "en-GB")} km` : null)}
      ${row(L.mot, c.mot_status)}${row(L.tax, c.tax_status)}</div>
    ${(c.drives || []).length ? `<h2>${t.drove.title}</h2><div class="vlist tl">${[...c.drives].reverse().map((d) => `<div class="tlrow novisit"><span class="tldot seen"></span>
      <b>${esc(joinNames(d.names || []))}</b>${d.maybe ? `<span class="muted small">${t.likely}</span>` : ""}<span class="tltime">${dayLabel(Date.parse(d.at))} ${hhmm(Date.parse(d.at))}</span></div>`).join("")}</div>` : ""}
    <div class="actions"><button data-carfix="${esc(c.plate)}">${t.fixPlate}</button><button data-carlookup="${esc(c.plate)}">${t.lookup}</button>
      <button data-carrename="${esc(c.plate)}" data-name="${esc(c.name)}">${t.rename}</button><button class="danger" data-carforget="${esc(c.plate)}">${t.remove}</button></div>
    ${visits.length ? `<h2>${t.lastVisits}</h2><div class="vlist">${visits.map(visitRow).join("")}</div>` : ""}
    <div class="actions"><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

/** Recognition: Let · Normal · Høj (the machine's own marked "anbefalet"), and "Avanceret" with each part on or off. */
let advOpen = false;  // ("Avanceret" stays open across the refresh every 6 s)
document.addEventListener("toggle", (ev) => { if (ev.target.id === "lvladv") advOpen = ev.target.open; }, true);
function levelRow() {
  const r = S.recognition, L = t.s.lvl;
  if (!r || !S.settings.detect) return "";
  const rank = { low: 0, normal: 1, high: 2 };
  const btn = (k) => `<button class="${r.level === k ? "on" : ""}" data-level="${k}">${L[k]}${r.recommended === k ? ` <span class="muted small">(${L.rec})</span>` : ""}</button>`;
  const heavy = r.level !== "custom" && rank[r.level] > rank[r.recommended];
  const part = (k) => `<label class="switch"><div class="txt"><b>${L.parts[k][0]}</b><span class="muted small">${L.parts[k][1]}</span></div>
    <span class="tg"><input type="checkbox" data-part="${k}" ${r.parts[k] ? "checked" : ""}><span></span></span></label>`;
  const cost = (r.reid_ms ? `<div class="muted small">${fmt(L.cost, { r: r.reid_ms })}</div>` : "") + (r.strong_ms ? `<div class="muted small">${fmt(L.costStrong, { r: r.strong_ms })}</div>` : "");
  return `<div class="switch mid" style="display:block"><div class="txt"><b>${L.title}${r.level === "custom" ? ` · ${L.custom}` : ""}</b>
    <span class="muted small">${L.txt[r.level]}</span></div>
    <div class="seg" style="margin-top:8px">${["low", "normal", "high"].map(btn).join("")}</div>
    ${heavy ? `<div class="why">${L.heavy}</div>` : ""}
    <details id="lvladv" style="margin-top:8px" ${advOpen ? "open" : ""}><summary class="muted">${L.adv}</summary>${["reid", "bodyplus", "allframes"].map(part).join("")}${cost}</details></div>`;
}

// what each switch needs; "level" = the recognition level's parts (body and clothes need detection, more frames need faces)
function needs() {
  const p = (S.recognition && S.settings.detect && S.recognition.parts) || {};
  return { faces: ["detect", "clips"], plates: ["detect", "clips"], presence: ["faces", "detect", "clips"], detect: ["clips"],
           presence_persons: ["presence", "faces", "detect", "clips"],
           level: p.allframes ? ["faces", "detect", "clips"] : p.reid || p.bodyplus ? ["detect", "clips"] : [] };
}
function usersOf(key) { const s = S.settings, N = needs(); return Object.keys(N).filter((k) => (k === "level" || s[k]) && N[k].includes(key)); }
const nameOf = (k) => (k === "level" ? t.s.lvl.title : t.names[k]);

function toggle(key, label, txt) {
  const s = S.settings, N = needs();
  const locked = s[key] && usersOf(key).length > 0;
  const adds = !s[key] && N[key] ? N[key].filter((n) => !s[n]).map(nameOf) : [];
  return `<label class="switch"><div class="txt"><b>${label}</b><span class="muted small">${txt}</span>
    ${adds.length ? `<div class="muted small" style="margin-top:4px">${fmt(t.s.turnsOn, { x: adds.join(", ") })}</div>` : ""}</div>
    <span class="tg"><input type="checkbox" data-set="${key}" ${s[key] ? "checked" : ""} ${locked ? "disabled" : ""}><span></span></span></label>`;
}

/** One line for the whole card: which switches are locked on, and by what (instead of the same line under each). */
function lockedLine() {
  const s = S.settings;
  const locked = ["clips", "detect", "faces"].filter((k) => s[k] && usersOf(k).length);
  if (!locked.length) return "";
  const by = [...new Set(locked.flatMap(usersOf))].filter((u) => !locked.includes(u));
  return `<div class="small" style="color:var(--warn);margin:2px 0 6px">${fmt(t.s.lockedBy, { a: joinNames(locked.map(nameOf)), x: joinNames(by.map(nameOf)) })}</div>`;
}

// Eufy's own built-in quick responses are recorded in English: shown in the page's language (the doorbell still plays them in English)
const VOICE_DA = { "excuse me, can i help you": "Undskyld, kan jeg hjælpe?", "please leave it at the door": "Læg den ved døren", "we will be right there": "Vi kommer lige" };
function voiceTitle(name) {
  const k = String(name || "").trim().replace(/[?.!]+$/, "").toLowerCase();
  return lang === "da" && VOICE_DA[k] ? VOICE_DA[k] : String(name || "");
}

/** "Hurtige svar": per doorbell with quick responses, up to 3 of them as buttons on a ring's notification. */
function quickRows() {
  const bells = S.cameras.filter((c) => c.doorbell && (c.voices || []).length);
  if (!bells.length) return "";
  const picked = S.settings.quick_responses || {};
  return `<div class="muted small" style="margin:12px 0 2px">${t.s.quick}</div><div class="muted small" style="margin-bottom:6px">${t.s.quickTxt}</div>
    ${bells.map((c) => {
      const on = picked[c.sn] || c.voices.slice(0, 3).map((v) => v.id);
      return `${bells.length > 1 ? `<div class="small" style="margin:6px 0 4px"><b>${esc(c.name)}</b></div>` : ""}
        <div class="filters" style="flex-wrap:wrap">${c.voices.map((v) => `<button class="${on.includes(v.id) ? "on" : ""}" data-qr="${v.id}" data-qrsn="${esc(c.sn)}">${esc(voiceTitle(v.name))}</button>`).join("")}
          <button class="${on.length ? "" : "on"}" data-qroff="${esc(c.sn)}">${t.s.quickOff}</button></div>`;
    }).join("")}`;
}

function pageSettings() {
  const s = S.settings;
  const phones = S.phones || [];
  // packages: only cameras with Eufy's package detection see them
  const canPackages = S.cameras.some((c) => c.packages);
  const kinds = ["person", "car", "animal", "ring", ...(canPackages ? ["package"] : [])];
  const camRows = S.cameras.map((c) => `<div class="switch"><div class="txt"><b>${esc(c.name)}</b>
      <span class="muted small">${c.power === "mains" ? `${t.mains} · ${t.s.alwaysLive}` : c.solar ? t.solar : t.battery}</span>
      <div><button class="link" data-cam="${esc(c.sn)}">${t.cs.open}</button></div>
</div>
      ${c.power === "mains" ? `<span class="tg" title="${t.s.alwaysLive}"><input type="checkbox" data-live-sw="${esc(c.sn)}" ${c.always_live ? "checked" : ""}><span></span></span>` : ""}</div>`).join("");
  const stationRows = (S.stations || []).filter((x) => Object.keys(x.props_meta || {}).length || (x.commands || []).length)
    .map((x) => `<div class="switch"><div class="txt"><b>${esc(x.name)}</b><span class="muted small">HomeBase</span>
      <div><button class="link" data-station="${esc(x.sn)}">${t.cs.open}</button></div></div></div>`).join("");
  return `<h2>${t.s.notify}</h2><div class="card">
      <div class="muted small" style="margin-bottom:6px">${t.s.phones}</div>
      ${phones.length ? phones.map((p) => `<label class="switch"><div class="txt"><b>${esc(p.name)}</b></div><span class="tg"><input type="checkbox" data-phone="${esc(p.service)}" ${(s.notify || []).includes(p.service) ? "checked" : ""}><span></span></span></label>`).join("") : `<div class="muted">${t.s.noPhones}</div>`}
      <div class="muted small" style="margin:12px 0 6px">${t.s.kinds}</div>
      <div class="filters" style="flex-wrap:wrap">${kinds.map((k) => `<button class="${(s.notify_on || []).includes(k) ? "on" : ""}" data-kind="${k}">${t.s.kind[k]}</button>`).join("")}</div>
      ${canPackages ? "" : `<div class="muted small">${t.s.noPackages}</div>`}
      <label class="switch"><div class="txt"><b>${t.s.skipKnown}</b></div><span class="tg"><input type="checkbox" data-set="notify_skip_known" ${s.notify_skip_known ? "checked" : ""}><span></span></span></label>
      <label class="switch"><div class="txt"><b>${t.s.unknownPet}</b><span class="muted small">${t.s.unknownPetTxt}</span></div><span class="tg"><input type="checkbox" data-set="animals_notify_unknown" ${s.animals_notify_unknown ? "checked" : ""}><span></span></span></label>
      ${quickRows()}
    </div>
    <h2>${t.s.recog}</h2><div class="card">${lockedLine()}
      ${toggle("clips", ...t.s.clips)}${toggle("detect", ...t.s.detect)}${toggle("faces", ...t.s.faces)}${toggle("plates", ...t.s.plates)}${plateKeyRow()}${toggle("presence", ...t.s.presence)}${s.presence ? toggle("presence_persons", ...t.s.presencePersons) : ""}${levelRow()}
      <div class="switch mid"><div class="txt"><b>${t.s.keep}</b></div><select data-num="clip_hours" style="width:auto">${[6, 12, 24, 48, 72].map((h) => `<option value="${h}" ${s.clip_hours === h ? "selected" : ""}>${fmt(t.s.hours, { n: h })}</option>`).join("")}</select></div>
      <div class="switch mid"><div class="txt"><b>${t.s.maxMb}</b></div><select data-num="clip_max_mb" style="width:auto">${[250, 500, 1000, 2000].map((m) => `<option value="${m}" ${s.clip_max_mb === m ? "selected" : ""}>${m >= 1000 ? `${m / 1000} GB` : `${m} MB`}</option>`).join("")}</select></div>
    </div>
    ${typeof bdSection === "function" ? bdSection() : ""}
    ${typeof mkSection === "function" ? mkSection() : ""}
    ${typeof vcSection === "function" ? vcSection() : ""}
    ${typeof ptSection === "function" ? ptSection() : ""}
    <h2>${t.s.cams}</h2><div class="card">${camRows || `<div class="muted">${t.noCams}</div>`}${stationRows}
      ${S.cameras.some((c) => c.power === "mains") ? `<p class="muted small" style="margin-bottom:0">${t.s.alwaysLiveTxt}</p>` : ""}</div>
    <h2>${t.s.adv}</h2><div class="card">
      ${toggle("frigate", ...t.s.rtsp)}
      <div class="switch mid"><div class="txt"><b>${t.s.log[0]}</b><span class="muted small">${t.s.log[1]}</span></div>
        <select data-str="log_level" style="width:auto">${["info", "debug"].map((v) => `<option value="${v}" ${s.log_level === v ? "selected" : ""}>${v === "info" ? "Info" : "Debug"}</option>`).join("")}</select></div>
      <div class="actions"><button data-open="frigate">${t.s.frigate}</button><button data-open="compreface">${t.s.compreface}</button><button data-open="guide">${t.s.guide}</button></div>
    </div>`;
}

// the car lookup by Home Assistant's country: the key's setting and where a free key is had (NL needs none)
const PLATE_KEYS = { DK: ["motorapi_key", "MotorAPI", "https://www.motorapi.dk"], NO: ["vegvesen_key", "Statens vegvesen", "https://www.vegvesen.no/om-oss/om-organisasjonen/apne-data/"],
                     GB: ["dvla_key", "DVLA", "https://developer-portal.driver-vehicle-licensing.api.gov.uk/"] };
let plateKeyState = null;  // "ok" | "bad" | null (after saving)
function plateKeyRow() {
  const k = PLATE_KEYS[String(S.country || "").toUpperCase()];
  if (!S.settings.plates || !k) return "";
  const saved = !!S.settings[k[0]];
  const st = plateKeyState === "bad" ? `<span class="keybad">${t.s.keyBad}</span>` : plateKeyState === "ok" || saved ? `<span class="keyok">${OK}${t.s.keyOk}</span>` : "";
  return `<div class="switch" style="display:block"><div class="txt"><b>${t.s.keyTitle}</b>
      <span class="muted small">${fmt(t.s.keyHint, { p: k[1] })} <a href="${k[2]}" target="_blank" rel="noopener">${esc(k[2].replace(/^https:\/\/(www\.)?/, "").split("/")[0])}</a></span></div>
    <div class="row" style="margin-top:8px"><input id="platekey" type="password" autocomplete="off" placeholder="${saved ? "••••••••" : t.s.keyPh}">
      <button class="primary" id="saveplatekey">${t.save}</button></div><div class="small" style="margin-top:6px">${st}</div></div>`;
}

function pct(a, b) { return b ? Math.min(100, Math.round((a / b) * 100)) : 0; }
function gb(n) { return n >= 1e9 ? `${(n / 1e9).toLocaleString(lang === "da" ? "da-DK" : "en-GB", { maximumFractionDigits: 1 })} GB` : `${Math.round(n / 1e6)} MB`; }

function pageStatus() {
  const st = S.status || {}, miss = S.missing || [];
  const stations = S.stations.map((x) => { const h = S.health[x.sn] || {}; return `<div class="kv"><span>${esc(x.name)}</span><span>${h.state === "ok" || !h.state ? OK : WAIT}</span></div>`; }).join("");
  return `${miss.length ? `<h2>${t.st.missing}</h2><div class="card">${miss.map((m) => `<div class="miss" style="padding:6px 0">${t.st.m[m.key] || m.key}</div>`).join("")}
      ${S.login.auth ? `<div style="margin-top:10px"><div class="muted small">${t.codeHelp}</div><div class="row" style="margin-top:6px"><input id="code" type="text" inputmode="numeric" placeholder="${t.code}"><button class="primary" id="sendcode">${t.sendCode}</button></div></div>` : ""}</div>` : ""}
    <h2>${t.st.conn}</h2><div class="card"><div class="kv"><span>${S.login.connected ? t.st.connOk : t.st.connBad}</span><span>${S.login.connected ? OK : NO}</span></div>${stations}</div>
    <h2>${t.st.use}</h2><div class="card">
      <div class="kv"><span>${t.st.cpu}</span><span>${(st.cpu ?? 0).toLocaleString(lang === "da" ? "da-DK" : "en-GB")} %</span></div><div class="bar"><i style="width:${Math.min(100, st.cpu || 0)}%"></i></div>
      <div class="kv"><span>${t.st.ram}</span><span>${gb(st.ram || 0)}</span></div><div class="bar"><i style="width:${pct(st.ram, st.ram_total)}%"></i></div>
      ${st.disk ? `<div class="kv"><span>${t.st.disk}</span><span>${gb(st.disk.free)}</span></div><div class="bar"><i style="width:${100 - pct(st.disk.free, st.disk.total)}%"></i></div>` : ""}
      <div class="kv"><span>${t.st.clips}</span><span>${gb(st.clips || 0)} / ${gb(st.clips_max || 0)}</span></div><div class="bar"><i style="width:${pct(st.clips, st.clips_max)}%"></i></div>
      ${st.clips ? `<div class="actions"><button class="danger" id="delall">${t.delAll} (${gb(st.clips)})</button></div>` : ""}
    </div>
    <h2>${t.st.problems}</h2><div class="card">${(st.problems || []).length ? st.problems.map((p) => `<div class="kv"><span>${t.st.p[p.key] || p.key}</span><span class="muted small">${ago(p.at)}</span></div>`).join("") : `<div class="muted">${t.st.noProblems}</div>`}</div>
    <p class="muted small" style="text-align:center">${t.st.version} ${esc(S.version)}</p>`;
}

const PAGES = { cams: pageCams, visits: pageVisits, people: pagePeople, cars: pageCars, settings: pageSettings, status: pageStatus };

/**
 * Only what changed is changed (0.14 replaced the whole page every 6 s: pictures reloaded, scrolling and typing were lost).
 * The new page is compared node by node with what is shown; a picture or video is kept unless its address changed, and a
 * field being typed in is left alone.
 */
function morph(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) { from.replaceWith(to); return; }
  if (from.nodeType === 3) { if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue; return; }
  if (from.nodeType !== 1) return;
  if (from === document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(from.nodeName)) return;  // (being used)
  for (const a of [...from.attributes]) if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
  for (const a of [...to.attributes]) if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
  if (from.nodeName === "INPUT") {
    if (from.type === "checkbox") from.checked = to.hasAttribute("checked");
    else if (from.value !== (to.getAttribute("value") || "") && to.hasAttribute("value")) from.value = to.getAttribute("value");
  }
  if (from.nodeName === "SELECT") {
    const sel = [...to.options].find((o) => o.hasAttribute("selected"));
    if (sel) from.value = sel.value;
  }
  if (from.nodeName === "VIDEO" || from.nodeName === "IMG") return;  // (their attributes are enough: the picture isn't reloaded)
  const kb = [...to.children];
  const onlyKeyed = [...to.childNodes].every((n) => (n.nodeType === 1 ? n.dataset && n.dataset.key : n.nodeType === 3 && !n.nodeValue.trim()));
  if (kb.length && onlyKeyed) {
    // rows with a key (a visit, a person): matched by it, not by place - a new visit on top doesn't reload every thumbnail
    const old = new Map([...from.children].filter((c) => c.dataset && c.dataset.key).map((c) => [c.dataset.key, c]));
    kb.forEach((n, i) => {
      const was = old.get(n.dataset.key);
      if (was) { old.delete(n.dataset.key); morph(was, n); } else { /* new */ }
      const el = was && was.isConnected ? was : n;
      if (from.children[i] !== el) from.insertBefore(el, from.children[i] || null);
    });
    for (const rest of old.values()) rest.remove();
    while (from.children.length > kb.length) from.lastElementChild.remove();
    for (const node of [...from.childNodes]) if (node.nodeType !== 1) node.remove();
    return;
  }
  const a = [...from.childNodes], b = [...to.childNodes];
  for (let i = 0; i < b.length; i++) {
    if (i < a.length) morph(a[i], b[i]);
    else from.appendChild(b[i]);
  }
  for (let i = b.length; i < a.length; i++) a[i].remove();
}

function patch(el, html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const wrap = el.cloneNode(false);  // (its own id and class kept - only the inside is compared)
  wrap.append(tpl.content);
  morph(el, wrap);
}

let renderedTab = null;
function render() {
  if (!S) return;
  const title = $("#title");
  if (title.textContent !== t.tabs[tab]) title.textContent = t.tabs[tab];
  const conn = $("#conn"), dot = `dot ${S.login.connected ? ((S.missing || []).length ? "warn" : "ok") : "bad"}`;
  if (conn.className !== dot) conn.className = dot;
  patch($("#tabs"), Object.keys(PAGES).map((k) => `<button class="${k === tab ? "active" : ""}" data-tab="${k}" aria-label="${t.tabs[k]}">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[k]}</svg>${t.tabs[k]}</button>`).join(""));
  const keepVideo = [...document.querySelectorAll("video")].some((v) => !v.paused);
  if (keepVideo && tab === "visits" && renderedTab === "visits") return;  // (don't cut off a clip being watched)
  if (renderedTab !== tab) { $("#page").innerHTML = PAGES[tab](); renderedTab = tab; }  // (another page: drawn fresh)
  else patch($("#page"), PAGES[tab]());
  if (guideOpen) renderGuide();
}

/* ---------- live ---------- */

let liveSession = null;
function loadScript(src) {
  return new Promise((ok, fail) => { const el = document.createElement("script"); el.src = src; el.onload = ok; el.onerror = fail; document.head.appendChild(el); });
}

function openLive(sn) {
  const c = S.cameras.find((x) => x.sn === sn);
  if (!c || !c.online) return;
  const max = c.live_max;
  const sheet = $("#sheet");
  sheet.innerHTML = `<div class="panel"><h3>${esc(c.name)}</h3><div class="livebox" id="livebox" style="background-image:url('api/snapshot/${esc(sn)}.jpg?t=${c.snapshot_at || 0}')">
    <video id="livevideo" muted playsinline autoplay></video>
    <span class="livemsg" id="livemsg">${t.liveStart}</span>
    <span class="chip count" id="livecount"><i class="rec"></i>${t.live}</span></div><p class="muted small" id="livetxt">${max ? fmt(t.liveLeft, { s: max }) : t.liveMains}</p>
    <div class="actions"><button class="primary" data-close>${t.close}</button></div></div>`;
  sheet.hidden = false;
  const video = $("#livevideo");
  let left = max;
  clearInterval(openLive.timer);
  liveSession = new LiveSession({
    hass: parentHass(window), sn, maxSeconds: max,
    play: (url) => playHls(video, url, loadScript),
    playWebRtc: (entity) => playWebRtc(parentHass(window), entity, video),
    onState: (state, info) => {
      if (info && info.error) console.warn(`EufyNest live: ${info.error}`);
      const box = $("#livebox"), msg = $("#livemsg");
      if (!box) return;
      box.classList.toggle("on", state === "live");
      const text = { starting: t.liveStart, no_ha: t.liveNoHa, no_camera: t.liveNoHa, failed: t.liveFailed, ended: t.liveEnded }[state];
      if (msg) { msg.textContent = text || ""; msg.hidden = !text; }
      if (state === "no_ha" || state === "no_camera" || state === "failed") { const tx = $("#livetxt"); if (tx) tx.hidden = true; }
      if (state === "live" && max) {
        openLive.timer = setInterval(() => {
          left -= 1;
          const el = $("#livetxt");
          if (el) el.textContent = fmt(t.liveLeft, { s: Math.max(0, left) }).replace(/&amp;/g, "&");
          if (left <= 0) clearInterval(openLive.timer);
        }, 1000);
      }
    },
  });
  liveSession.start();
}

function closeSheet() {
  clearInterval(openLive.timer);
  if (liveSession) { liveSession.stop(); liveSession = null; }  // (stopped at once - the camera goes back to sleep)
  if (typeof bdClosed === "function") bdClosed();  // (the boundary editor: its playback stopped)
  if (typeof mkClosed === "function") mkClosed();  // (the masks editor)
  $("#sheet").hidden = true;
  $("#sheet").innerHTML = "";
  guideOpen = false;
}

document.addEventListener("visibilitychange", () => { if (document.hidden && liveSession) closeSheet(); });

/* ---------- a camera's (or HomeBase's) own settings: what Eufy has for the model, as the integration shows them ---------- */

const PL = {  // property -> [Danish, English]
  batteryTemperature: ["Batteritemperatur", "Battery temperature"], chargingStatus: ["Opladningsstatus", "Charging status"],
  powerSource: ["Strømkilde", "Power source"], lastChargingDays: ["Dage siden opladning", "Days since charging"],
  lastChargingTotalEvents: ["Hændelser siden opladning", "Events since charging"], lastChargingRecordedEvents: ["Optagelser siden opladning", "Recordings since charging"],
  lastChargingFalseEvents: ["Falske alarmer siden opladning", "False alarms since charging"], detectionStatisticsWorkingDays: ["Arbejdsdage", "Working days"],
  detectionStatisticsDetectedEvents: ["Registrerede hændelser", "Detected events"], detectionStatisticsRecordedEvents: ["Optagede hændelser", "Recorded events"],
  enabled: ["Tændt", "Enabled"], motionDetection: ["Bevægelsesregistrering", "Motion detection"], motionDetectionTypeHuman: ["Personregistrering", "Person detection"],
  motionDetectionTypeHumanRecognition: ["Ansigtsgenkendelse (Eufy)", "Face recognition (Eufy)"], motionDetectionTypePet: ["Dyreregistrering", "Pet detection"],
  motionDetectionTypeVehicle: ["Bilregistrering", "Vehicle detection"], motionDetectionTypeAllOtherMotions: ["Anden bevægelse", "Other motion"],
  petDetection: ["Dyreregistrering", "Pet detection"], soundDetection: ["Lydregistrering", "Sound detection"], audioRecording: ["Lydoptagelse", "Audio recording"],
  statusLed: ["Status-LED", "Status LED"], autoNightvision: ["Automatisk nattesyn", "Auto night vision"], antitheftDetection: ["Tyverialarm", "Anti-theft detection"],
  light: ["Lys", "Light"], microphone: ["Mikrofon", "Microphone"], speaker: ["Højttaler", "Speaker"], motionTracking: ["Bevægelsessporing", "Motion tracking"],
  videoWdr: ["WDR", "WDR"], recordingEndClipMotionStops: ["Stop klip når bevægelsen stopper", "End clip when motion stops"],
  chimeIndoor: ["Indendørs ringeklokke", "Indoor chime"], chimeHomebase: ["Ringelyd på HomeBase", "HomeBase chime"],
  notificationPerson: ["Eufy-besked: person", "Eufy notification: person"], notificationPet: ["Eufy-besked: dyr", "Eufy notification: pet"],
  notificationVehicle: ["Eufy-besked: bil", "Eufy notification: vehicle"], notificationRing: ["Eufy-besked: ringer", "Eufy notification: ring"],
  notificationMotion: ["Eufy-besked: bevægelse", "Eufy notification: motion"], notificationAllOtherMotion: ["Eufy-besked: anden bevægelse", "Eufy notification: other motion"],
  powerWorkingMode: ["Strømtilstand", "Power mode"], videoStreamingQuality: ["Streamingkvalitet", "Streaming quality"],
  videoRecordingQuality: ["Optagekvalitet", "Recording quality"], nightvision: ["Nattesyn", "Night vision"], motionDetectionSensitivity: ["Bevægelsesfølsomhed", "Motion sensitivity"],
  motionDetectionType: ["Registreringstype", "Motion detection type"], notificationType: ["Beskedtype", "Notification type"],
  speakerVolume: ["Højttalerlydstyrke", "Speaker volume"], ringtoneVolume: ["Ringetonens lydstyrke", "Ringtone volume"],
  chimeHomebaseRingtoneVolume: ["Ringetonens lydstyrke på HomeBase", "HomeBase ringtone volume"], recordingClipLength: ["Kliplængde (sek.)", "Clip length (s)"],
  recordingRetriggerInterval: ["Tid før ny optagelse (sek.)", "Retrigger interval (s)"], notificationIntervalTime: ["Tid mellem beskeder", "Notification interval"],
  alarmVolume: ["Alarmlydstyrke", "Alarm volume"], promptVolume: ["Lydstyrke for meddelelser", "Prompt volume"], alarmTone: ["Alarmtone", "Alarm tone"],
  timeFormat: ["Tidsformat", "Time format"], autoEndAlarm: ["Stop alarm automatisk", "End alarm automatically"], turnOffAlarmWithButton: ["Sluk alarm med knap", "Turn off alarm with button"],
  notificationSwitchModeApp: ["Besked ved tilstandsskift: app", "Notify on mode change: app"], notificationSwitchModeSchedule: ["Besked ved tilstandsskift: tidsplan", "Notify on mode change: schedule"],
  notificationSwitchModeGeofence: ["Besked ved tilstandsskift: geofence", "Notify on mode change: geofence"],
};
const plabel = (n) => (PL[n] ? PL[n][lang === "da" ? 0 : 1] : n);

/** The entity kind a property becomes - the same rule as the integration's (props.py). */
function propKind(m) {
  if (!m) return null;
  if (m.writeable && m.type === "boolean") return "switch";
  if (m.writeable && m.type === "number" && m.states) return "select";
  if (m.writeable && m.type === "number") return m.min !== undefined && m.max !== undefined ? "number" : null;
  if (!m.writeable && m.type !== undefined) return "info";
  return null;
}

function propRows(sn, props, meta, skip = []) {
  const names = Object.keys(meta).filter((n) => PL[n] && !skip.includes(n));
  const of = (k) => names.filter((n) => propKind(meta[n]) === k);
  const info = of("info").filter((n) => props[n] !== undefined).map((n) => {
    const m = meta[n], v = m.states ? (m.states[String(props[n])] ?? props[n]) : props[n];
    return `<div class="kv"><span>${esc(plabel(n))}</span><span>${esc(v)}${m.unit && !m.states ? ` ${esc(m.unit)}` : ""}</span></div>`;
  }).join("");
  const sw = of("switch").map((n) => `<label class="switch"><div class="txt"><b>${esc(plabel(n))}</b></div><span class="tg"><input type="checkbox" data-prop="${esc(n)}" data-psn="${esc(sn)}" ${props[n] ? "checked" : ""}><span></span></span></label>`).join("");
  const sel = of("select").map((n) => `<div class="switch mid"><div class="txt"><b>${esc(plabel(n))}</b></div><select data-prop="${esc(n)}" data-psn="${esc(sn)}" data-ptype="select" style="width:auto;max-width:55%">${Object.entries(meta[n].states).map(([k, l]) => `<option value="${esc(k)}" ${String(props[n]) === String(k) ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>`).join("");
  const num = of("number").map((n) => { const m = meta[n], v = props[n] ?? m.min; return `<div class="switch" style="display:block"><div class="row"><b class="grow">${esc(plabel(n))}</b><span class="muted" id="pv-${esc(n)}">${esc(v)}</span></div>
    <input type="range" min="${m.min}" max="${m.max}" step="${m.step || 1}" value="${esc(v)}" data-prop="${esc(n)}" data-psn="${esc(sn)}" data-ptype="number" style="width:100%"></div>`; }).join("");
  return { info, controls: sw + sel + num };
}

function openCam(sn) {
  const c = S.cameras.find((x) => x.sn === sn);
  if (!c) return;
  const cs = t.cs, p = c.props || {}, rows = propRows(sn, p, c.props_meta || {}, c.temperature != null ? ["batteryTemperature"] : []);
  const person = p.personName && !/^(unknown|ukendt)$/i.test(p.personName) ? p.personName : null;
  const ev = c.last_event;
  const top = [
    `<div class="kv"><span>${cs.person}</span><span>${person ? esc(person) : `<span class="muted">${cs.noPerson}</span>`}</span></div>`,
    `<div class="kv"><span>${cs.lastEvent}</span><span>${ev ? `${esc(cs.kinds[ev.kind] || ev.kind)} · ${ago(ev.at)}` : `<span class="muted">${cs.none}</span>`}</span></div>`,
    c.battery != null && c.power !== "mains" ? `<div class="kv"><span>${cs.battery}</span><span>${c.battery}%${c.charging ? ` · ${cs.charging}` : ""}</span></div>` : "",
    c.temperature != null ? `<div class="kv"><span>${cs.temperature}</span><span>${esc(c.temperature)} °C</span></div>` : "",
    c.signal != null ? `<div class="kv"><span>${cs.signal}</span><span>${t.signal[c.signal] || c.signal}${c.rssi != null ? ` · ${esc(c.rssi)} dBm` : ""}</span></div>` : "",
  ].join("");
  // the boundary line (Grænse): optional - with one, away needs the feet crossing it outwards
  const nl = (S.lines || []).filter((l) => l.sn === sn).length;
  const bd = `<div class="card bdcard"><div class="row"><div class="grow"><b>${t.bd.btn}</b><div class="muted small">${nl ? (nl === 1 ? t.bd.line1 : fmt(t.bd.lines, { n: nl })) : t.bd.none}</div></div>
      <button class="${nl ? "on" : "primary"}" data-bd="${esc(sn)}">${t.bd.btn}</button></div></div>`;
  $("#sheet").innerHTML = `<div class="panel"><h3>${esc(c.name)}</h3>${bd}<div class="card">${top}${rows.info}</div>
    ${rows.controls ? `<div class="card">${rows.controls}</div><p class="muted small">${c.power !== "mains" ? cs.wakes : ""}</p>` : ""}
    <div class="actions"><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

function openStation(sn) {
  const x = (S.stations || []).find((y) => y.sn === sn);
  if (!x) return;
  const cs = t.cs, rows = propRows(sn, x.props || {}, x.props_meta || {});
  const btn = [(x.commands || []).includes("stationTriggerAlarmSound") ? `<button data-scmd="alarm_off" data-ssn="${esc(sn)}">${cs.alarmOff}</button>` : "",
               (x.commands || []).includes("stationReboot") ? `<button class="danger" data-scmd="reboot" data-ssn="${esc(sn)}">${cs.reboot}</button>` : ""].join("");
  $("#sheet").innerHTML = `<div class="panel"><h3>${esc(x.name)}</h3>${rows.info ? `<div class="card">${rows.info}</div>` : ""}
    ${rows.controls ? `<div class="card">${rows.controls}</div>` : ""}${btn ? `<div class="actions">${btn}</div>` : ""}
    <div class="actions"><button data-close>${t.close}</button></div></div>`;
  $("#sheet").hidden = false;
}

async function setProp(sn, name, value) {
  const r = await act("set_property", { sn, name, value });
  if (r) toast(t.cs.saved);
}

/* ---------- "Who is it?": the visit's face and every name (the notification's "Vælg…" opens here) ---------- */

let who = { vid: null, face: 0, correct: null, add: false };
function openWho(vid, correct = null, keepFace = null, add = false) {
  const v = S.visits.find((x) => x.id === vid);
  const sheet = $("#sheet");
  if (!v) { toast(t.visitGone); return; }
  if (keepFace === null) newKind = "home";
  const fnames = v.face_names || [];
  // the face being named: the one asked about, else the first still without a name
  const first = correct ? Math.max(0, fnames.indexOf(correct)) : Math.max(0, fnames.findIndex((x) => !x));
  // (adding a person: the first face without a name, else none - a name only on the visit)
  const firstFree = fnames.findIndex((x) => !x);
  who = { vid, face: keepFace !== null ? keepFace : add ? firstFree : first, correct, add };
  const names = residentsFirst(S.settings.household || [], S.settings).filter((n) => n !== correct);
  const G = guestsOf(S.settings);
  const n = Math.max(1, v.faces || 0);
  // one picture per face found (up to 5): tap the face, then the name - a named face shows its name and a tick
  const faces = n > 1 || add ? `<p class="muted small" style="margin:0 0 6px">${t.pickFace}</p><div class="facepick">${Array.from({ length: Math.min(5, v.faces || 0) }, (_x, i) =>
    `<button class="facebtn ${i === who.face ? "sel" : ""} ${fnames[i] ? "named" : ""}" data-face="${i}"><img alt="" src="api/face/${esc(v.id)}.jpg?i=${i}">${fnames[i] ? `<span class="fname">${OK}${esc(fnames[i])}</span>` : ""}</button>`).join("")}
    ${add ? `<button class="facebtn noface ${who.face === -1 ? "sel" : ""}" data-face="-1"><span>${t.noFaceOpt}</span></button>` : ""}</div>`
    : `<img class="face" alt="" src="api/face/${esc(v.id)}.jpg" onerror="this.style.display='none'">`;
  sheet.innerHTML = `<div class="panel"><h3>${correct ? fmt(t.notX, { n: correct }) : add ? t.addPersonVisit : t.itsWho}</h3>
    <div class="row" style="align-items:flex-start;gap:14px">${n > 1 || add ? "" : faces}
      <div class="grow muted small">${clock(v.start)}<br>${(v.cameras || []).map((c) => esc(c.name)).join(ARROW)}</div></div>
    ${n > 1 || add ? faces : ""}
    ${v.teachable ? "" : `<p class="muted small">${t.noFaceHere}</p>`}
    ${correct ? `<p class="muted small">${fmt(t.correctTxt, { n: correct })}</p>` : ""}
    <div id="whomsg" class="whomsg" hidden></div>
    <div class="names">${names.map((x) => `<button class="big" data-teach="${esc(v.id)}" data-name="${esc(x)}">${esc(x)}${G.has(x) ? ` <span class="muted small">· ${t.guestTag}</span>` : ""}</button>`).join("")}
      ${correct ? `<button class="big" data-teach="${esc(v.id)}" data-name="">${t.unknownBtn}</button>` : ""}</div>
    <div class="row" style="margin-top:12px"><input id="whoname" type="text" placeholder="${t.newPerson}" maxlength="40" autocomplete="off">
      <button id="whonew" data-visit="${esc(v.id)}">${t.add}</button></div>${kindSeg()}
    <div class="actions"><button data-close>${t.close}</button></div></div>`;
  sheet.hidden = false;
}

async function teachFromSheet(vid, name, isNew) {
  const msg = $("#whomsg");
  for (const b of document.querySelectorAll("[data-teach]")) b.disabled = true;
  try {
    const args = { visit: vid, name, new: isNew, face: who.vid === vid ? who.face : 0 };
    const r = who.correct && who.vid === vid
      ? await api("api/action", { method: "POST", body: JSON.stringify({ action: "correct", args: { visit: vid, from: who.correct, to: name || null, face: args.face } }) })
      : who.add && who.vid === vid && who.face === -1
        ? await api("api/action", { method: "POST", body: JSON.stringify({ action: "add_name", args: { visit: vid, name } }) })  // (a name only - nothing learnt)
        : await api("api/action", { method: "POST", body: JSON.stringify({ action: "teach", args }) });
    S = r.state;
    const named = r.result && (r.result.named || r.result.added || (who.correct && !r.result.taught && name));
    const text = who.correct && !name ? fmt(t.corrected, { n: who.correct }) : fmt(named ? t.namedOnly : t.taught, { n: name });
    render();
    // several faces: the sheet stays - the named one gets its tick, the next one without a name is chosen; all named: closed
    const v = S.visits.find((x) => x.id === vid);
    const left = v && (v.face_names || []).length > 1 ? (v.face_names || []).findIndex((x) => !x) : -1;
    if (left >= 0 && !who.correct) {
      openWho(vid, null, left);
      const m = $("#whomsg");
      if (m) { m.hidden = false; m.className = "whomsg ok"; m.textContent = text.replace(/&amp;/g, "&"); }
      return;
    }
    if (msg) { msg.hidden = false; msg.className = "whomsg ok"; msg.textContent = text.replace(/&amp;/g, "&"); }
    setTimeout(() => { if ($("#whomsg")) closeSheet(); }, 1600);
  } catch (e) {
    if (msg) { msg.hidden = false; msg.className = "whomsg bad"; msg.textContent = errText(e).replace(/&amp;/g, "&"); }
    for (const b of document.querySelectorAll("[data-teach]")) b.disabled = false;
  }
}

/** The visit asked for in Home Assistant's address (?eufynest_visit=…, from the notification's "Vælg…") - or this page's own. */
function askedVisit() {
  const read = (loc) => { try { return new URLSearchParams(loc.search).get("eufynest_visit") || ((loc.hash || "").match(/eufynest_visit=([\w-]+)/) || [])[1] || null; } catch (_e) { return null; } };
  let id = null;
  try { id = window.parent && window.parent !== window ? read(window.parent.location) : null; } catch (_e) { id = null; }
  return id || read(window.location);
}

function route() {
  if (typeof bdRoute === "function") bdRoute();  // (?eufynest_line=: the suggested line's editor)
  const id = askedVisit();
  if (!id || route.done === id) return;
  route.done = id;
  tab = "visits";
  render();
  const v = S.visits.find((x) => x.id === id);
  // (the notification's "Vælg…": straight to naming when someone is still unknown; else the visit's own sheet)
  if (v && isUnknown(v)) openWho(id); else openVisit(id);
}

/* ---------- guide ---------- */

let draft = null;
function openGuide() {
  guideOpen = true;
  guideStep = 0;
  newKind = "home";
  const sug = S.suggest || {};
  draft = { notify: [...(S.settings.notify || [])], household: [...(S.settings.household || [])], guests: [...guestsOf(S.settings)],
            clips: S.settings.guide_done ? S.settings.clips : sug.clips, detect: S.settings.guide_done ? S.settings.detect : sug.detect,
            faces: S.settings.faces, plates: S.settings.plates, presence: S.settings.presence };
  renderGuide();
}

function renderGuide() {
  const g = t.g, sheet = $("#sheet");
  const steps = 5;
  let body = "";
  if (guideStep === 0) {
    body = `<h3>${g.login}</h3>${S.login.connected ? `<p>${fmt(g.loginOk, { n: S.cameras.length })}</p>` : `<p>${g.loginWait}</p>`}
      ${S.login.auth ? `<p class="muted small">${t.codeHelp}</p><div class="row"><input id="gcode" type="text" inputmode="numeric" placeholder="${t.code}"><button class="primary" id="gsend">${t.sendCode}</button></div>` : ""}`;
  } else if (guideStep === 1) {
    body = `<h3>${g.phones}</h3>${(S.phones || []).length ? S.phones.map((p) => `<label class="switch"><div class="txt"><b>${esc(p.name)}</b></div><span class="tg"><input type="checkbox" data-gphone="${esc(p.service)}" ${draft.notify.includes(p.service) ? "checked" : ""}><span></span></span></label>`).join("") : `<p class="muted">${t.s.noPhones}</p>`}`;
  } else if (guideStep === 2) {
    body = `<h3>${g.names}</h3><p class="muted small">${g.namesTxt}</p>${draft.household.map((n, i) => `<div class="row" style="margin-bottom:6px"><span class="grow">${esc(n)}</span><button data-gguest="${i}">${draft.guests.includes(n) ? t.guestTag : t.livesHere}</button><button class="danger" data-gdel="${i}">${t.remove}</button></div>`).join("")}
      <div class="row"><input id="gname" type="text" placeholder="${t.addName}" maxlength="40"><button class="primary" id="gadd">${t.add}</button></div>${kindSeg()}`;
  } else if (guideStep === 3) {
    const rows = [["clips", t.s.clips], ["detect", t.s.detect], ["faces", t.s.faces], ["plates", t.s.plates], ["presence", t.s.presence]];
    body = `<h3>${g.features}</h3><p class="muted small">${g.featuresTxt}</p>${rows.map(([k, [l, x]]) => `<label class="switch"><div class="txt"><b>${l}</b><span class="muted small">${x}</span></div><span class="tg"><input type="checkbox" data-gf="${k}" ${draft[k] ? "checked" : ""}><span></span></span></label>`).join("")}`;
  } else {
    const phones = (S.phones || []).filter((p) => draft.notify.includes(p.service)).map((p) => p.name);
    const on = ["clips", "detect", "faces", "plates", "presence"].filter((k) => draft[k]).map((k) => t.names[k]);
    body = `<h3>${g.summary}</h3><p>${g.summaryTxt}</p><div class="card"><div class="kv"><span>${phones.length ? fmt(g.sumPhones, { x: phones.join(", ") }) : g.sumNone}</span></div>
      ${draft.household.length ? `<div class="kv"><span>${fmt(g.sumNames, { x: draft.household.map((n) => (draft.guests.includes(n) ? `${n} (${t.guestTag.toLowerCase()})` : n)).join(", ") })}</span></div>` : ""}
      ${on.map((x) => `<div class="kv"><span>${esc(x)}</span><span>${OK}</span></div>`).join("")}</div>`;
  }
  sheet.innerHTML = `<div class="panel"><div class="steps">${Array.from({ length: steps }, (_v, i) => `<i class="${i <= guideStep ? "done" : ""}"></i>`).join("")}</div>${body}
    <div class="actions" style="justify-content:space-between">${guideStep ? `<button data-gback>${g.back}</button>` : `<button data-gskip>${g.skip}</button>`}
    <button class="primary" data-gnext>${guideStep === steps - 1 ? g.done : g.next}</button></div></div>`;
  sheet.hidden = false;
}

async function guideNext() {
  if (guideStep < 4) { guideStep += 1; renderGuide(); return; }
  const ok = await setSettings({ notify: draft.notify, household: draft.household, guests: draft.guests.filter((n) => draft.household.includes(n)), clips: !!(draft.clips || draft.detect || draft.faces || draft.plates || draft.presence),
                                 detect: !!(draft.detect || draft.faces || draft.plates || draft.presence), faces: !!(draft.faces || draft.presence),
                                 plates: !!draft.plates, presence: !!draft.presence, camera_roles: S.roles, guide_done: true });
  if (ok) closeSheet();
}

/* ---------- Frigate and CompreFace ---------- */

const MY = "https://my.home-assistant.io/redirect";
async function openFrigate() {
  const f = t.f, sheet = $("#sheet");
  sheet.innerHTML = `<div class="panel"><h3>Frigate</h3><p class="muted">…</p></div>`;
  sheet.hidden = false;
  let fr;
  try { fr = await api("api/frigate"); } catch (e) { toast(errText(e)); closeSheet(); return; }
  let body = `<p>${f.intro}</p>`;
  if (!fr.found) {
    body += `<p class="muted">${f.missing}</p><div class="actions"><a class="btn" target="_blank" rel="noopener" href="${MY}/supervisor_store/">${f.install}</a></div>`;
  } else if (!fr.rtsp_on) {
    body += `<p>${f.found}</p><p class="muted">${f.rtspOff}</p>`;
  } else {
    body += `<p>${fr.api ? f.found : f.foundNoApi}</p><div class="muted small" style="margin:8px 0 4px">${f.perCam}</div>
      ${fr.cameras.map((c) => `<div class="kv"><span>${esc(c.name)}</span><span class="muted small" style="text-align:right">${c.mode === "live" ? f.modeLive : f.modeReplay}</span></div>`).join("")}
      <pre id="fyaml">${esc(fr.yaml)}</pre><div class="actions"><button id="fcopy">${f.copy}</button>${fr.api ? `<button class="primary" id="fauto">${f.auto}</button>` : ""}
      ${fr.backups.length ? `<button data-fundo="${esc(fr.backups[0])}">${f.undo}</button>` : ""}</div><div id="fprev"></div>`;
  }
  sheet.innerHTML = `<div class="panel"><h3>Frigate</h3>${body}<div class="actions"><button data-close>${t.close}</button></div></div>`;
}

async function frigatePreview() {
  try {
    const r = await api("api/frigate/preview", { method: "POST", body: "{}" });
    $("#fprev").innerHTML = `<p><b>${t.f.preview}</b></p><pre class="diff">${r.diff.map((d) => `<span class="${d.op === "+" ? "add" : "del"}">${d.op} ${esc(d.line)}</span>`).join("\n")}</pre>
      <div class="actions"><button class="primary" id="fconfirm">${t.f.confirm}</button></div>`;
  } catch (e) { toast(errText(e)); }
}

async function openCompre() {
  const c = t.c, sheet = $("#sheet");
  sheet.innerHTML = `<div class="panel"><h3>CompreFace</h3><p class="muted">…</p></div>`;
  sheet.hidden = false;
  let d = { found: false };
  try { d = await api("api/compreface"); } catch (_e) { /* not there */ }
  const connected = S.settings.compreface_key && S.settings.compreface_url;
  let body = `<p>${c.honest}</p>`;
  if (connected) body += `<p><b>${c.connected}</b></p><p class="muted small">${c.copyTaught}</p>`;
  else if (!d.found) body += `<p class="muted">${c.missing}</p><div class="actions"><a class="btn" target="_blank" rel="noopener" href="${MY}/supervisor_store/">${c.install}</a></div>`;
  if (!connected && d.found) {
    body += `<p>${fmt(c.found, { u: d.url })}</p><input id="cemail" type="email" placeholder="${c.email}" autocomplete="off"><div style="height:8px"></div>
      <input id="cpass" type="password" placeholder="${c.password}" autocomplete="off"><p class="muted small">${c.once}</p>
      <div class="actions"><button class="primary" id="cconnect" data-url="${esc(d.url)}">${c.connect}</button></div>
      <p class="muted small" style="margin-top:14px">${c.orKey}</p><div class="row"><input id="ckey" type="text" placeholder="${c.key}"><button id="ckeysave" data-url="${esc(d.url)}">${t.save}</button></div>
      <p class="muted small">${c.copyTaught}</p>`;
  }
  sheet.innerHTML = `<div class="panel"><h3>CompreFace</h3>${body}<div class="actions"><button data-close>${t.close}</button></div></div>`;
}

/* ---------- events ---------- */

document.addEventListener("click", async (ev) => {
  const el = ev.target.closest("button, a");
  const row = !el && ev.target.closest("[data-visitrow]");
  if (row) { openVisit(row.dataset.visitrow); return; }
  const carRow = !el && ev.target.closest("[data-car]");
  if (carRow) { openCar(carRow.dataset.car); return; }
  const card = !el && ev.target.closest("[data-person]");
  if (card && !ev.target.closest("label")) { openPerson(card.dataset.person); return; }
  if (!el) {
    if (ev.target.id === "sheet") closeSheet();
    return;
  }
  const d = el.dataset;
  if (d.tab) { tab = d.tab; render(); window.scrollTo(0, 0); return; }
  if (d.filter) { filter = d.filter; render(); return; }
  if (d.live) { openLive(d.live); return; }
  if ("close" in d) { closeSheet(); return; }
  if (d.vclip !== undefined && d.vid) { openVisit(d.vid, d.vclip === "all" ? "all" : Number(d.vclip)); const p = $("#vplayer"); if (p) p.play().catch(() => {}); return; }
  if (d.tlday !== undefined && d.pname) { personDay = Number(d.tlday); const b = $("#tlbox"); if (b) b.innerHTML = timelineHtml(d.pname, personDay); return; }
  if (d.vpet !== undefined && d.vid) { openAnimal(d.vid, Number(d.vpet), d.pname || null); return; }
  if (d.petname && d.vid) { await nameAnimal(d.vid, Number(d.i), d.petname, undefined, d.from || null); return; }
  if (el.id === "petsave") { const n = $("#petname").value.trim(); if (n) await nameAnimal(d.vid, Number(d.i), n, $("#petkind").value, d.from || null); return; }
  if (d.petunknown) { await nameAnimal(d.petunknown, Number(d.i), null, undefined, d.from); return; }
  if (d.pet) { openPet(d.pet); return; }
  if (d.delpetpic && d.pname) { if (await act("forget_animal_picture", { name: d.pname, id: d.delpetpic })) openPet(d.pname); return; }
  if (d.petrename) { const to = prompt(t.rename, d.petrename); if (to && to.trim()) { if (await act("rename_animal", { from: d.petrename, to: to.trim() })) openPet(to.trim()); } return; }
  if (d.petforget) { if (confirm(fmt(t.confirmRemove, { n: d.petforget }).replace(/&[a-z#0-9]+;/g, ""))) { await act("forget_animal", { name: d.petforget }); closeSheet(); } return; }
  if (d.addperson) { openWho(d.addperson, null, null, true); return; }
  if (d.vface !== undefined && d.vid) { const k = Number(d.vface); if (d.fname) openWho(d.vid, d.fname, k); else openWho(d.vid, null, k); return; }
  if (d.who) { openWho(d.who); return; }
  if (d.notname) { openWho(d.notname, d.name); return; }
  if (d.face !== undefined && el.classList.contains("facebtn")) {
    who.face = Number(d.face);
    document.querySelectorAll(".facebtn").forEach((b) => b.classList.toggle("sel", b === el));
    return;
  }
  if (d.delprint) {
    if (!confirm(t.delPrintAsk)) return;
    await act("delete_print", { name: d.pname, id: d.delprint });
    return;
  }
  if (d.delneg) {
    if (!confirm(t.delNegAsk)) return;
    await act("delete_negative", { name: d.pname, id: d.delneg });
    return;
  }
  if (d.cam) { openCam(d.cam); return; }
  if (d.bd) { openCamLines(d.bd); return; }
  if ("bdtipno" in d) { try { localStorage.setItem(BD_TIP, "1"); } catch (_e) { /* not kept */ } render(); return; }
  if (d.station) { openStation(d.station); return; }
  if (d.scmd) {
    if (d.scmd === "reboot" && !confirm(t.cs.rebootAsk)) return;
    if (await act("station_command", { sn: d.ssn, command: d.scmd })) toast(t.cs.done);
    return;
  }
  if (d.teach) { await teachFromSheet(d.teach, d.name, false); return; }
  if (el.id === "whonew") {
    const v = $("#whoname").value.trim();
    if (!v) return;
    if (!(S.settings.household || []).includes(v) && !(await act("add_person", { name: v, guest: newKind === "guest" }))) return;
    await teachFromSheet(d.visit, v, true);
    return;
  }
  if (d.delvisit) {
    if (!confirm(t.delVisitAsk)) return;
    const r = await act("delete_visit", { visit: d.delvisit });
    if (r) closeSheet();  // the visit is gone - its sheet with it
    if (r) toast(fmt(t.freed, { x: gb((r.result || {}).freed || 0) }).replace(/&amp;/g, "&"));
    return;
  }
  if (el.id === "saveplatekey") {
    const key = $("#platekey").value.trim();
    if (!key) return;
    el.disabled = true;
    try {
      const r = await api("api/action", { method: "POST", body: JSON.stringify({ action: "plate_key", args: { key } }) });
      S = r.state;
      plateKeyState = "ok";
    } catch (e) {
      plateKeyState = e.code === "bad_key" ? "bad" : null;
      if (e.code !== "bad_key") toast(errText(e));
    }
    $("#platekey").value = "";
    $("#platekey").blur();
    render();
    return;
  }
  if (el.id === "delall") {
    if (!confirm(fmt(t.delAllAsk, { x: gb((S.status || {}).clips || 0) }).replace(/&amp;/g, "&"))) return;
    const r = await act("delete_all_clips", {});
    if (r) toast(fmt(t.freed, { x: gb((r.result || {}).freed || 0) }).replace(/&amp;/g, "&"));
    return;
  }
  if (el.id === "addname") { const v = $("#newname").value.trim(); if (v && await act("add_person", { name: v, guest: newKind === "guest" })) newKind = "home"; return; }
  if (d.newkind) {
    // "Bor her" / "Gæst" for the name about to be added (the guide keeps its own list)
    newKind = d.newkind;
    for (const b of el.parentElement.querySelectorAll("[data-newkind]")) b.classList.toggle("on", b === el);
    return;
  }
  if (d.moveguest !== undefined) {
    const guest = d.guest === "1", name = d.moveguest;
    if (guestsOf(S.settings).has(name) === guest) return;
    if (await act("set_guest", { name, guest })) {
      toast(fmt(guest ? t.movedGuest : t.movedHome, { n: name }).replace(/&amp;/g, "&"));
      if (d.insheet) openPerson(name);
    }
    return;
  }
  if (d.rename) { const to = prompt(t.rename, d.rename); if (to && to.trim() && to.trim() !== d.rename) await act("rename_person", { from: d.rename, to: to.trim() }); return; }
  if (d.forget) { if (confirm(fmt(t.confirmRemove, { n: d.forget }).replace(/&[a-z#0-9]+;/g, ""))) await act("forget_person", { name: d.forget }); return; }
  if (d.carrename) { const to = prompt(t.rename, d.name); if (to && to.trim()) await act("rename_plate", { plate: d.carrename, name: to.trim() }); return; }
  if (d.carfix) {
    const to = prompt(t.fixPlateAsk, prettyPlate(d.carfix));
    if (!to || !to.trim()) return;
    let r = await act("correct_plate", { plate: d.carfix, to });
    if (r && r.result && r.result.conflict) {
      if (!confirm(t.mergeAsk)) return;
      r = await act("correct_plate", { plate: d.carfix, to, merge: true });
    }
    if (r && r.result && r.result.ok) toast(r.result.merged ? t.merged : lookupText(r.result, r.result.plate));
    else if (r && r.result && r.result.error) toast(t.fixPlateBad);
    return;
  }
  if (d.vcar !== undefined && d.vid) { openPlateFix(d.vid, Number(d.vcar)); return; }
  if (d.pickcar) { await fixVisitPlate(d.vid, Number(d.i), d.pickcar); return; }
  if (el.id === "saveplatefix") { const to = $("#platefix").value.trim(); if (to) await fixVisitPlate(d.vid, Number(d.i), to); return; }
  if ("addcar" in d) {
    $("#sheet").innerHTML = `<div class="panel"><h3>${t.addCar}</h3>
      <label class="small muted">${t.addCarPlate}</label><input id="acplate" type="text" autocomplete="off" autocapitalize="characters" placeholder="AB 12 345">
      <label class="small muted" style="margin-top:8px;display:block">${t.addCarName}</label><input id="acname" type="text" autocomplete="off" placeholder="${t.addCarNamePh}">
      <div class="actions"><button class="primary" id="acsave">${t.save}</button><button data-close>${t.close}</button></div></div>`;
    $("#sheet").hidden = false;
    $("#acplate").focus();
    return;
  }
  if (el.id === "acsave") {
    const plate = $("#acplate").value.trim(), name = $("#acname").value.trim();
    if (!plate || !name) { toast(t.addCarMissing); return; }
    const r = await act("add_car", { plate, name });
    const res = (r && r.result) || {};
    if (res.ok) { closeSheet(); toast(lookupText(res, res.plate)); }
    else if (r) toast(res.error === "bad_plate" ? t.addCarBad : res.error === "no_name" ? t.addCarMissing : t.fixPlateBad);
    return;
  }
  if (d.carlookup) {
    const r = await act("lookup_plate", { plate: d.carlookup });
    if (r) toast(lookupText((r.result || {}), d.carlookup));
    return;
  }
  if (d.carforget) { if (confirm(fmt(t.confirmRemove, { n: d.carforget }).replace(/&[a-z#0-9]+;/g, ""))) await act("forget_plate", { plate: d.carforget }); return; }
  if (d.qroff) {  // "Ingen": no quick-reply buttons for this doorbell
    await setSettings({ quick_responses: { ...(S.settings.quick_responses || {}), [d.qroff]: [] } });
    return;
  }
  if (d.qr !== undefined && d.qrsn) {
    const c = S.cameras.find((x) => x.sn === d.qrsn);
    const all = S.settings.quick_responses || {};
    const on = [...(all[d.qrsn] || (c ? c.voices.slice(0, 3).map((v) => v.id) : []))];
    const id = Number(d.qr), i = on.indexOf(id);
    if (i >= 0) on.splice(i, 1);
    else if (on.length >= 3) { toast(t.s.quickMax); return; }
    else on.push(id);
    await setSettings({ quick_responses: { ...all, [d.qrsn]: on } });
    return;
  }
  if (d.level) { await setSettings({ recognition: d.level }); return; }
  if (d.kind) {
    const on = new Set(S.settings.notify_on || []);
    on.has(d.kind) ? on.delete(d.kind) : on.add(d.kind);
    await setSettings({ notify_on: [...on] });
    return;
  }
  if (d.open === "frigate") return openFrigate();
  if (d.open === "compreface") return openCompre();
  if (d.open === "guide") return openGuide();
  if (el.id === "sendcode" || el.id === "gsend") { const v = $(el.id === "sendcode" ? "#code" : "#gcode").value.trim(); if (v) await act("code", { code: v }); return; }
  if ("gnext" in d) return guideNext();
  if ("gback" in d) { guideStep -= 1; renderGuide(); return; }
  if ("gskip" in d) { await setSettings({ guide_done: true }); closeSheet(); return; }
  if (el.id === "gadd") {
    const v = $("#gname").value.trim();
    if (v && !draft.household.includes(v)) { draft.household.push(v); if (newKind === "guest") draft.guests.push(v); }
    renderGuide();
    return;
  }
  if (d.gguest !== undefined) {
    const n = draft.household[Number(d.gguest)];
    draft.guests = draft.guests.includes(n) ? draft.guests.filter((x) => x !== n) : [...draft.guests, n];
    renderGuide();
    return;
  }
  if (d.gdel) { draft.household.splice(Number(d.gdel), 1); renderGuide(); return; }
  if (el.id === "fcopy") { try { await navigator.clipboard.writeText($("#fyaml").textContent); toast(t.f.copied); } catch (_e) { /* select it instead */ } return; }
  if (el.id === "fauto") return frigatePreview();
  if (el.id === "fconfirm") {
    try { await api("api/frigate/apply", { method: "POST", body: JSON.stringify({ confirm: true }) }); toast(t.f.added); openFrigate(); } catch (e) { toast(errText(e)); }
    return;
  }
  if (d.fundo) { try { await api("api/frigate/undo", { method: "POST", body: JSON.stringify({ backup: d.fundo }) }); toast(t.f.undone); } catch (e) { toast(errText(e)); } return; }
  if (el.id === "cconnect" || el.id === "ckeysave") {
    const body = el.id === "cconnect" ? { url: d.url, email: $("#cemail").value, password: $("#cpass").value } : { url: d.url, key: $("#ckey").value };
    try { const r = await api("api/compreface/connect", { method: "POST", body: JSON.stringify(body) }); S = r.state; toast(t.c.connected); openCompre(); } catch (e) { toast(errText(e)); }
  }
});

/**
 * People → Add picture: each photo sent to the app (the camera or the gallery on a phone). One face is taught at once;
 * several: tap the right one; none: said so. Progress per file; the gallery refreshed after.
 */
async function uploadPhotos(name, files) {
  let taught = 0, i = 0;
  for (const f of files) {
    i += 1;
    toast(fmt(t.photoBusy, { i, n: files.length }).replace(/&amp;/g, "&"));
    let r;
    try {
      const resp = await fetch(`api/people/${encodeURIComponent(name)}/photo`, { method: "POST", body: f, headers: { "content-type": f.type || "application/octet-stream" } });
      r = await resp.json().catch(() => ({}));
      if (!resp.ok) { toast(r.code === "too_big" ? t.photoBig : r.code === "not_picture" ? t.photoBad : errText(r)); continue; }
    } catch (e) { toast(errText(e)); continue; }
    if (r.status === "taught") taught += 1;
    else if (r.status === "none") toast(t.photoNone);
    else if (r.status === "poor") toast(t.photoPoor);
    else if (r.status === "choose") {
      const pick = await chooseFace(r.faces);
      const c = await fetch(`api/people/${encodeURIComponent(name)}/photo/choose`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: r.token, i: pick }) }).then((x) => x.json()).catch(() => ({}));
      if (c.status === "taught") taught += 1;
      else if (c.status === "poor") toast(t.photoPoor);
    }
  }
  toast(fmt(t.photoDone, { k: taught, n: files.length }).replace(/&amp;/g, "&"));
  await load();
}

/** Animals → Add picture: each photo's animal found, cropped and learnt under the name (the photo itself isn't kept). */
async function uploadPetPhotos(name, kind, files) {
  let taught = 0, i = 0;
  for (const f of files) {
    i += 1;
    toast(fmt(t.an.busy, { i, n: files.length }).replace(/&amp;/g, "&"));
    let r;
    try {
      const resp = await fetch(`api/animals/${encodeURIComponent(name)}/photo?kind=${encodeURIComponent(kind || "")}`, { method: "POST", body: f, headers: { "content-type": f.type || "application/octet-stream" } });
      r = await resp.json().catch(() => ({}));
      if (!resp.ok) { toast(r.code === "too_big" ? t.photoBig : r.code === "not_picture" ? t.photoBad : errText(r)); continue; }
    } catch (e) { toast(errText(e)); continue; }
    if (r.status === "taught") taught += 1;
    else if (r.status === "busy") toast(t.an.wait);
    else toast(t.an.noneIn);
  }
  toast(fmt(t.an.done, { k: taught, n: files.length }).replace(/&amp;/g, "&"));
  await load();
  if (taught && $("#sheet") && !$("#sheet").hidden) openPet(name);
}

/** Several faces in one photo: their pictures to tap - resolves with the index, or null for none of them. */
function chooseFace(faces) {
  return new Promise((resolve) => {
    const sheet = $("#sheet");
    sheet.innerHTML = `<div class="panel"><h3>${t.photoWhich}</h3><div class="facepick">${faces.map((src, i) =>
      `<button class="facebtn" data-pickphoto="${i}"><img alt="" src="${src}"></button>`).join("")}</div>
      <div class="actions"><button data-pickphoto="">${t.photoNoneOf}</button></div></div>`;
    sheet.hidden = false;
    const done = (ev) => {
      const b = ev.target.closest("[data-pickphoto]");
      if (!b) return;
      sheet.removeEventListener("click", done);
      sheet.hidden = true;
      sheet.innerHTML = "";
      resolve(b.dataset.pickphoto === "" ? null : Number(b.dataset.pickphoto));
    };
    sheet.addEventListener("click", done);
  });
}

document.addEventListener("change", async (ev) => {
  const el = ev.target, d = el.dataset;
  if (d.grpname !== undefined && el.value) {
    // "p:Anna" a person, "a:Rex" one of the household's animals, "-" the choice taken back
    const undo = el.value === "-", kind = el.value.startsWith("a:") ? "animal" : "person";
    const name = undo ? "" : el.value.replace(/^[pa]:/, "");
    const r = await act("name_person", { visit: d.vid, index: Number(d.grpname), name, kind, clear: undo });
    if (r) { toast(undo ? t.grp.undone : fmt(t.grp.saved, { n: name })); openVisit(d.vid); }
    return;
  }
  if (d.photo && el.files && el.files.length) { const files = [...el.files]; el.value = ""; await uploadPhotos(d.photo, files); return; }
  if (d.petphoto !== undefined && el.files && el.files.length) {
    const files = [...el.files]; el.value = "";
    const name = d.petphoto || ($("#newpet") ? $("#newpet").value.trim() : "");
    if (!name) { toast(t.an.needName); return; }
    await uploadPetPhotos(name, d.petkind || ($("#newpetkind") ? $("#newpetkind").value : "other"), files);
    return;
  }
  if (d.prop) {
    const v = el.type === "checkbox" ? el.checked : Number(el.value);
    await setProp(d.psn, d.prop, v);
    return;
  }
  if (d.set) { await setSettings({ [d.set]: el.checked }); return; }
  if (d.part) { await setSettings({ ...S.recognition.parts, [d.part]: el.checked, recognition: "custom" }); return; }
  if (d.num) { await setSettings({ [d.num]: Number(el.value) }); return; }
  if (d.str) { await setSettings({ [d.str]: el.value }); return; }
  if (d.phone) {
    const on = new Set(S.settings.notify || []);
    el.checked ? on.add(d.phone) : on.delete(d.phone);
    await setSettings({ notify: [...on] });
    return;
  }
  if (d.role) { await setSettings({ camera_roles: { ...S.roles, [d.role]: el.value } }); return; }
  if (d.liveSw) { await act("always_live", { sn: d.liveSw, on: el.checked }); return; }
  if (d.gphone) { el.checked ? draft.notify.push(d.gphone) : (draft.notify = draft.notify.filter((x) => x !== d.gphone)); return; }
  if (d.gf) {
    draft[d.gf] = el.checked;
    if (el.checked && ["faces", "plates", "presence", "detect"].includes(d.gf)) { draft.clips = true; if (d.gf !== "detect") draft.detect = true; if (d.gf === "presence") draft.faces = true; }
    renderGuide();
  }
});

document.addEventListener("input", (ev) => {
  const el = ev.target;
  if (el.id === "vsearch") { query = el.value; clearTimeout(window.__qt); window.__qt = setTimeout(render, 150); return; }
  if (el.dataset && el.dataset.ptype === "number") { const o = document.getElementById(`pv-${el.dataset.prop}`); if (o) o.textContent = el.value; }
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && ev.target.id === "newname") $("#addname").click();
  if (ev.key === "Enter" && ev.target.id === "gname") $("#gadd").click();
  if (ev.key === "Escape" && !$("#sheet").hidden) closeSheet();
});

haLook();
load();
// (not while a sheet is open or something on the page is being typed in)
setInterval(() => {
  const a = document.activeElement;
  const typing = !!(a && a.nodeName && /^(INPUT|SELECT|TEXTAREA)$/.test(a.nodeName));
  if (!document.hidden && $("#sheet").hidden && !typing) load();
}, 6000);
