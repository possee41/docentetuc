# ZeroSSL RSA DV SSL CA 2 intermediate

`www.educaciontuc.gov.ar` serves its leaf certificate without the intermediate
`ZeroSSL RSA DV SSL CA 2` (issued by `Sectigo Public Server Authentication Root R46`).
Node and curl therefore reject the official RSS feed with
`unable to get local issuer certificate`.

This public intermediate is included only to complete that official chain. It is
loaded through `NODE_EXTRA_CA_CERTS` in `news-discovery.yml`; it does not disable
certificate validation or trust any non-public root.

Source: TLS handshake from `educaciontuc.gov.ar:443` (the same intermediate is
present in that host's chain). Subject/issuer verified with `openssl x509` on
2026-12-12.
