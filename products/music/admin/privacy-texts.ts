// The privacy policy in the five languages: a document, kept here whole rather than as UI keys in packages/i18n.
// Plain and true for what Catodi Music stores; a package that starts storing or sending something new updates every
// language here (and the store privacy labels).
import type { Lang } from "@catodi/i18n";

export type PrivacyText = {
  title: string;
  intro: string;
  /** Heading and paragraph, in the same order in every language. */
  sections: [string, string][];
  languages: string;
};

export const texts: Record<Lang, PrivacyText> = {
  en: {
    title: "Privacy",
    intro:
      "Catodi Music is a music app that a household runs on its own server for family and friends. It is not a company service. It keeps only what it needs to play your music, and it keeps it on that server.",
    sections: [
      [
        "What is stored",
        "Your name, your e-mail address if you gave one, your role and your language. For each device you sign in: its name, its type and when it was added and last used. What you play, your favourites, playlists and play history, so the app can show them to you.",
      ],
      [
        "Devices",
        "A device signs in with your password, your household account, or a code you approve on a device that is already signed in. It keeps its sign-in key in the system's secure storage; the server stores only a fingerprint of it, and of your password. The app does not use the camera, the microphone or your location.",
      ],
      [
        "Error reports and logs",
        "When the app hits an error it sends the error text, the app version, the platform and the system version. The server logs requests (time, address of the page, result, app or browser name) to find faults. Sign-in keys and stream links are removed from both. The web server in front may log your IP address for security.",
      ],
      [
        "What is never done",
        "No ads, no analytics, no tracking, nothing is sold or shared. Services outside this server, such as scrobbling or lyrics translation, receive nothing until you switch them on yourself. One exception: when you look for music to request, this server asks Tidal or MusicBrainz for your words without saying who you are, and the app loads the cover pictures straight from Tidal or the Cover Art Archive, which see your IP address. The server also looks up the library's artists, albums and songs at MusicBrainz, Wikipedia and ListenBrainz, never who listens to them.",
      ],
      [
        "Your choices",
        "You can sign out any device under Settings, My devices. To see or delete everything stored about you, ask the person who runs this server; they can remove your account and its data.",
      ],
    ],
    languages: "Languages",
  },
  de: {
    title: "Datenschutz",
    intro:
      "Catodi Music ist eine Musik-App, die ein Haushalt auf seinem eigenen Server für Familie und Freunde betreibt. Es ist kein Dienst einer Firma. Gespeichert wird nur, was zum Abspielen deiner Musik nötig ist, und nur auf diesem Server.",
    sections: [
      [
        "Was gespeichert wird",
        "Dein Name, deine E-Mail-Adresse, falls du eine angegeben hast, deine Rolle und deine Sprache. Für jedes angemeldete Gerät: sein Name, sein Typ und wann es hinzugefügt und zuletzt benutzt wurde. Was du abspielst, deine Favoriten, Playlists und dein Verlauf, damit die App sie dir zeigen kann.",
      ],
      [
        "Geräte",
        "Ein Gerät meldet sich mit deinem Passwort, deinem Haushaltskonto oder einem Code an, den du auf einem bereits angemeldeten Gerät bestätigst. Es bewahrt seinen Anmeldeschlüssel im sicheren Speicher des Systems auf; der Server speichert nur einen Fingerabdruck davon und von deinem Passwort. Die App nutzt weder Kamera noch Mikrofon noch deinen Standort.",
      ],
      [
        "Fehlerberichte und Protokolle",
        "Bei einem Fehler sendet die App den Fehlertext, die App-Version, die Plattform und die Systemversion. Der Server protokolliert Anfragen (Zeit, Adresse der Seite, Ergebnis, Name der App oder des Browsers), um Fehler zu finden. Anmeldeschlüssel und Stream-Links werden aus beidem entfernt. Der vorgeschaltete Webserver kann deine IP-Adresse aus Sicherheitsgründen protokollieren.",
      ],
      [
        "Was nie passiert",
        "Keine Werbung, keine Analyse, kein Tracking, nichts wird verkauft oder weitergegeben. Dienste außerhalb dieses Servers, etwa Scrobbling oder Übersetzung von Liedtexten, erhalten nichts, bis du sie selbst einschaltest. Eine Ausnahme: Wenn du Musik suchst, um sie zu wünschen, fragt dieser Server Tidal oder MusicBrainz nach deinen Worten, ohne zu sagen, wer du bist, und die App lädt die Coverbilder direkt von Tidal oder dem Cover Art Archive, die dabei deine IP-Adresse sehen. Außerdem schlägt der Server die Künstler, Alben und Lieder der Mediathek bei MusicBrainz, Wikipedia und ListenBrainz nach, nie, wer sie hört.",
      ],
      [
        "Deine Möglichkeiten",
        "Unter Einstellungen, Meine Geräte kannst du jedes Gerät abmelden. Um alles über dich Gespeicherte zu sehen oder zu löschen, frag die Person, die diesen Server betreibt; sie kann dein Konto samt Daten entfernen.",
      ],
    ],
    languages: "Sprachen",
  },
  it: {
    title: "Privacy",
    intro:
      "Catodi Music è un'app musicale che una famiglia gestisce sul proprio server per parenti e amici. Non è il servizio di un'azienda. Conserva solo ciò che serve per riprodurre la tua musica, e solo su quel server.",
    sections: [
      [
        "Cosa viene salvato",
        "Il tuo nome, il tuo indirizzo e-mail se ne hai dato uno, il tuo ruolo e la tua lingua. Per ogni dispositivo collegato: il nome, il tipo e quando è stato aggiunto e usato l'ultima volta. Cosa ascolti, i tuoi preferiti, le playlist e la cronologia, così l'app può mostrarteli.",
      ],
      [
        "Dispositivi",
        "Un dispositivo accede con la tua password, il tuo account di casa o un codice che approvi su un dispositivo già collegato. Conserva la sua chiave di accesso nella memoria sicura del sistema; il server ne salva solo un'impronta, come della tua password. L'app non usa la fotocamera, il microfono né la tua posizione.",
      ],
      [
        "Segnalazioni di errore e log",
        "Quando l'app incontra un errore invia il testo dell'errore, la versione dell'app, la piattaforma e la versione del sistema. Il server registra le richieste (ora, indirizzo della pagina, esito, nome dell'app o del browser) per trovare i guasti. Chiavi di accesso e link di streaming vengono tolti da entrambi. Il server web davanti può registrare il tuo indirizzo IP per sicurezza.",
      ],
      [
        "Cosa non succede mai",
        "Niente pubblicità, niente analisi, niente tracciamento, nulla viene venduto o condiviso. I servizi esterni a questo server, come lo scrobbling o la traduzione dei testi, non ricevono nulla finché non li attivi tu. Un'eccezione: quando cerchi musica da richiedere, questo server chiede a Tidal o MusicBrainz le tue parole senza dire chi sei, e l'app carica le copertine direttamente da Tidal o dal Cover Art Archive, che vedono il tuo indirizzo IP. Il server cerca anche gli artisti, gli album e i brani della libreria su MusicBrainz, Wikipedia e ListenBrainz, mai chi li ascolta.",
      ],
      [
        "Le tue scelte",
        "Puoi scollegare qualsiasi dispositivo in Impostazioni, I miei dispositivi. Per vedere o cancellare tutto ciò che è salvato su di te, chiedi a chi gestisce questo server: può rimuovere il tuo account e i suoi dati.",
      ],
    ],
    languages: "Lingue",
  },
  fr: {
    title: "Confidentialité",
    intro:
      "Catodi Music est une app de musique qu'un foyer fait tourner sur son propre serveur pour la famille et les amis. Ce n'est pas le service d'une entreprise. Elle ne garde que ce qu'il faut pour lire ta musique, et seulement sur ce serveur.",
    sections: [
      [
        "Ce qui est enregistré",
        "Ton nom, ton adresse e-mail si tu en as donné une, ton rôle et ta langue. Pour chaque appareil connecté : son nom, son type, sa date d'ajout et de dernière utilisation. Ce que tu écoutes, tes favoris, tes playlists et ton historique, pour que l'app puisse te les montrer.",
      ],
      [
        "Appareils",
        "Un appareil se connecte avec ton mot de passe, ton compte du foyer ou un code que tu approuves sur un appareil déjà connecté. Il garde sa clé de connexion dans le stockage sécurisé du système ; le serveur n'en garde qu'une empreinte, comme de ton mot de passe. L'app n'utilise ni l'appareil photo, ni le micro, ni ta position.",
      ],
      [
        "Rapports d'erreur et journaux",
        "Quand l'app rencontre une erreur, elle envoie le texte de l'erreur, la version de l'app, la plateforme et la version du système. Le serveur journalise les requêtes (heure, adresse de la page, résultat, nom de l'app ou du navigateur) pour trouver les pannes. Les clés de connexion et les liens de lecture en sont retirés. Le serveur web placé devant peut journaliser ton adresse IP par sécurité.",
      ],
      [
        "Ce qui n'arrive jamais",
        "Pas de publicité, pas de statistiques, pas de pistage, rien n'est vendu ni partagé. Les services extérieurs à ce serveur, comme le scrobbling ou la traduction des paroles, ne reçoivent rien tant que tu ne les actives pas toi-même. Une exception : quand tu cherches de la musique à demander, ce serveur interroge Tidal ou MusicBrainz avec tes mots sans dire qui tu es, et l'app charge les pochettes directement depuis Tidal ou le Cover Art Archive, qui voient ton adresse IP. Le serveur recherche aussi les artistes, les albums et les morceaux de la médiathèque sur MusicBrainz, Wikipedia et ListenBrainz, jamais qui les écoute.",
      ],
      [
        "Tes choix",
        "Tu peux déconnecter n'importe quel appareil dans Réglages, Mes appareils. Pour voir ou effacer tout ce qui est enregistré sur toi, demande à la personne qui gère ce serveur ; elle peut supprimer ton compte et ses données.",
      ],
    ],
    languages: "Langues",
  },
  es: {
    title: "Privacidad",
    intro:
      "Catodi Music es una app de música que un hogar ejecuta en su propio servidor para familia y amigos. No es el servicio de una empresa. Solo guarda lo necesario para reproducir tu música, y solo en ese servidor.",
    sections: [
      [
        "Qué se guarda",
        "Tu nombre, tu dirección de correo si diste una, tu rol y tu idioma. Por cada dispositivo conectado: su nombre, su tipo y cuándo se añadió y se usó por última vez. Lo que reproduces, tus favoritos, listas y tu historial, para que la app pueda mostrártelos.",
      ],
      [
        "Dispositivos",
        "Un dispositivo inicia sesión con tu contraseña, tu cuenta del hogar o un código que apruebas en un dispositivo ya conectado. Guarda su clave de acceso en el almacenamiento seguro del sistema; el servidor solo guarda una huella de ella y de tu contraseña. La app no usa la cámara, el micrófono ni tu ubicación.",
      ],
      [
        "Informes de error y registros",
        "Cuando la app sufre un error, envía el texto del error, la versión de la app, la plataforma y la versión del sistema. El servidor registra las peticiones (hora, dirección de la página, resultado, nombre de la app o del navegador) para encontrar fallos. Las claves de acceso y los enlaces de reproducción se eliminan de ambos. El servidor web de delante puede registrar tu dirección IP por seguridad.",
      ],
      [
        "Lo que nunca se hace",
        "Sin anuncios, sin analítica, sin rastreo, nada se vende ni se comparte. Los servicios fuera de este servidor, como el scrobbling o la traducción de letras, no reciben nada hasta que tú los activas. Una excepción: cuando buscas música para solicitarla, este servidor pregunta a Tidal o MusicBrainz por tus palabras sin decir quién eres, y la app carga las portadas directamente de Tidal o del Cover Art Archive, que ven tu dirección IP. El servidor también busca los artistas, álbumes y canciones de la biblioteca en MusicBrainz, Wikipedia y ListenBrainz, nunca quién los escucha.",
      ],
      [
        "Tus opciones",
        "Puedes cerrar la sesión de cualquier dispositivo en Ajustes, Mis dispositivos. Para ver o borrar todo lo que se guarda sobre ti, pregunta a la persona que gestiona este servidor; puede eliminar tu cuenta y sus datos.",
      ],
    ],
    languages: "Idiomas",
  },
};
