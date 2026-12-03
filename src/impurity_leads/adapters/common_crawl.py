import json
import threading
import time
from urllib.parse import urlparse

from impurity_leads.crawling.client import create_crawl_client

DEFAULT_TERMS = (
    "career",
    "job",
    "pipeline",
    "research",
    "press",
    "news",
    "procurement",
    "tender",
    "impurity",
    "nitrosamine",
    "stability",
    "analytical",
)


# CDX rows are ~0.5 KB, so 2000 stays far below the crawl response cap. A large
# domain unbounded exceeded it and was silently skipped.
CDX_LIMIT = 2000
RETRY_STATUSES = {502, 503, 504}
RETRIES = 2
RETRY_DELAY_SECONDS = 3.0


def filter_index_records(
    records: list[dict],
    domain: str,
    url_terms: tuple[str, ...] = DEFAULT_TERMS,
) -> list[dict]:
    normalized_domain = domain.lower().removeprefix("www.")
    output: list[dict] = []
    for record in records:
        url = record.get("url")
        if not url:
            continue
        parsed = urlparse(url)
        host = parsed.netloc.lower().removeprefix("www.")
        if host != normalized_domain:
            continue
        haystack = f"{parsed.path}?{parsed.query}".lower()
        if not any(term in haystack for term in url_terms):
            continue
        output.append(record)
    return output


class IndexNameCache:
    """The latest index name, fetched once and shared by every adapter in a run."""

    def __init__(self):
        self._lock = threading.Lock()
        self.value: str | None = None

    def get(self, fetch) -> tuple[str, bool]:
        with self._lock:
            fetched = self.value is None
            if fetched:
                self.value = fetch()
            return self.value, fetched


class CommonCrawlAdapter:
    collection_url = "https://index.commoncrawl.org/collinfo.json"
    index_root = "https://index.commoncrawl.org"

    def __init__(
        self,
        client=None,
        user_agent: str = "SVAK-Impurity-Lead-Research/0.1",
        max_urls_per_domain: int = 40,
        sleep_fn=time.sleep,
        index_cache: IndexNameCache | None = None,
        retry_sleep=time.sleep,
    ):
        self.client = client or create_crawl_client()
        self.user_agent = user_agent
        self.max_urls_per_domain = max_urls_per_domain
        self.sleep_fn = sleep_fn
        self.index_cache = index_cache or IndexNameCache()
        self.retry_sleep = retry_sleep

    def latest_index_name(self) -> str:
        name, fetched = self.index_cache.get(self._fetch_latest_index_name)
        if fetched:
            self.sleep_fn(1.0)
        return name

    def _fetch_latest_index_name(self) -> str:
        response = self.client.get(self.collection_url, headers={"User-Agent": self.user_agent})
        response.raise_for_status()
        collections = response.json() or []
        if not collections:
            raise RuntimeError("Common Crawl collection list is empty")
        return collections[0]["id"]

    def discover(self, domain: str, url_terms: tuple[str, ...] = DEFAULT_TERMS) -> list[str]:
        index_name = self.latest_index_name()
        response = None
        # The index server often answers 502/503/504 under load and succeeds
        # moments later, so retry those a few times before giving up.
        for attempt in range(RETRIES + 1):
            response = self.client.get(
                f"{self.index_root}/{index_name}-index",
                params={
                    "url": f"{domain}/*",
                    "output": "json",
                    "filter": ["status:200", "mime:text/html"],
                    "collapse": "urlkey",
                    "limit": CDX_LIMIT,
                },
                headers={"User-Agent": self.user_agent},
            )
            if response.status_code not in RETRY_STATUSES or attempt == RETRIES:
                break
            self.retry_sleep(RETRY_DELAY_SECONDS * (attempt + 1))
        # 404 means the domain has no captures in this crawl: nothing to add, not a failure.
        if response.status_code == 404:
            return []
        response.raise_for_status()
        records = [json.loads(line) for line in response.text.splitlines() if line.strip()]
        filtered = filter_index_records(records, domain, url_terms=url_terms)
        urls = list(dict.fromkeys(record["url"] for record in filtered))
        return urls[: self.max_urls_per_domain]
