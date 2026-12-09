"""Stage 9: Predict travel time using the saved 50-tree Random Forest model.

This script loads `ml/models/random_forest_model.joblib`, asks the user
for a delivery distance in kilometres, validates the input, formats it as
a 2D input expected by Scikit-learn, and prints the predicted travel time.
"""

import math
import os
import sys
from pathlib import Path
import joblib
import numpy as np
import pandas as pd

_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))
from optimization_engine.env_config import get_env_str


def get_model_path() -> Path:
    """Build the path to the saved model from combined `.env` or relative to this script."""
    configured = get_env_str("ML_MODEL_PATH", "")
    if configured:
        p = Path(configured)
        return p if p.is_absolute() else (_REPO_ROOT / p)
    ml_dir = Path(__file__).resolve().parent
    return ml_dir / "models" / "random_forest_model.joblib"


def load_saved_model(model_path: Path):
    """Load the pre-trained Random Forest model from disk."""
    if not model_path.exists():
        raise FileNotFoundError(
            f"Saved model not found at: {model_path}\n"
            "Run `py ml/train_model.py` first to generate the saved model."
        )

    # Load the already-trained 50-tree model without retraining.
    return joblib.load(model_path)


def parse_distance_input(raw_text: str) -> float | None:
    """Validate that user input is a finite number greater than zero."""
    try:
        distance = float(raw_text.strip())
    except ValueError:
        print("Invalid input: please enter a numeric distance (for example, 5.5).")
        return None

    # Reject NaN, infinity, zero, or negative distances.
    if not math.isfinite(distance) or distance <= 0:
        print("Invalid input: distance must be a finite number greater than 0 km.")
        return None

    return distance


def predict_travel_time(model, distance_km: float) -> float:
    """Format distance_km as 2D input and predict travel time in minutes."""
    # Scikit-learn models expect a 2D array/table of shape (n_samples, n_features).
    # For a single prediction with 1 feature, the shape must be (1, 1), not 1D (1,).
    distance_2d = np.array([[distance_km]], dtype=float)

    # Wrapping the 2D array with the original training column name ("distance_km")
    # matches what the model saw during training and prevents feature-name warnings.
    input_df = pd.DataFrame(distance_2d, columns=["distance_km"])

    # model.predict() returns a 1D array of predictions; take the first item [0].
    prediction = model.predict(input_df)
    return float(prediction[0])


def main() -> None:
    # Step 1: Locate and load the saved 50-tree Random Forest model.
    model_path = get_model_path()
    model = load_saved_model(model_path)
    print(f"Loaded saved model: {model_path}")

    # Step 2: Read a distance in kilometres from terminal input.
    raw_input = input("Enter distance in kilometres (must be > 0): ")

    # Step 3: Validate the entered distance.
    distance_km = parse_distance_input(raw_input)
    if distance_km is None:
        return

    # Step 4: Predict travel time using the loaded model.
    predicted_minutes = predict_travel_time(model, distance_km)

    # Step 5: Display the entered distance and predicted travel time.
    print("\nPrediction Result:")
    print(f"  - Entered distance:      {distance_km:.4f} km")
    print(f"  - Predicted travel time: {predicted_minutes:.2f} minutes")


if __name__ == "__main__":
    main()
