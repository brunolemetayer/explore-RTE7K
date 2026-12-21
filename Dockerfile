# API de recalcul (server/app.py) pour Railway ou tout hébergeur de conteneurs
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 RTE7K_DATA=/data
WORKDIR /app
COPY server/requirements.txt server/requirements.txt
RUN pip install --no-cache-dir -r server/requirements.txt
# rte7k/__init__ importe maps.py (folium) : on n'embarque que les modules utiles
COPY rte7k/data.py rte7k/sensitivity.py rte7k/
RUN touch rte7k/__init__.py
COPY server/ server/
EXPOSE 8000
CMD ["sh", "-c", "uvicorn server.app:app --host 0.0.0.0 --port ${PORT:-8000}"]
