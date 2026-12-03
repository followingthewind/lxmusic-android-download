# Daily recommendation attribution

The personalized daily recommendation design and tag vocabulary draw on
[laodouM/LX-Music-](https://github.com/laodouM/LX-Music-), commit
`6e04af4209795301a17d5a5c8ece4b316bbd0596`.

The reference project is distributed under the MIT License, copyright (c) 2026 MM.
Its license is retained in [licenses/laodouM-LX-Music-MIT.txt](licenses/laodouM-LX-Music-MIT.txt).

This implementation adapts preference scoring, exposure penalties and diversity
selection to five source platforms plus an aggregate mode. Local playback behavior
is measured separately. It does not integrate the reference project's MusicBrainz
or ListenBrainz metadata services.
