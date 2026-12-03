FROM python:3.12-slim
WORKDIR /app
RUN groupadd --gid 10001 orbit && useradd --uid 10001 --gid orbit --no-create-home orbit
COPY server.py .
COPY web ./web
RUN mkdir -p /data && chown orbit:orbit /data
USER orbit
ENV DATABASE_PATH=/data/game.sqlite3 PYTHONUNBUFFERED=1 HOST=0.0.0.0 PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=2)"
CMD ["python", "server.py"]
