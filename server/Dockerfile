FROM ubuntu:24.04 AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    g++ gcc git make zlib1g-dev ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY Makefile .
COPY src ./src
RUN make

FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends \
    zlib1g ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/server .
EXPOSE 9001
CMD ["./server"]
