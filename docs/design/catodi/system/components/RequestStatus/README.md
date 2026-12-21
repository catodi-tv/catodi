# RequestStatus
A request row with five phases (requested, searching, downloading N %, importing, available) as a segmented blue bar plus one sentence.

- Blue (`requested`) for everything in progress; green (`available`) only when it has arrived, then a "Watch" button.
- Failed or declined: `danger` text with the reason in plain words and a retry for managers.
- The manager's approval queue shows a `badge count` in the navigation.
