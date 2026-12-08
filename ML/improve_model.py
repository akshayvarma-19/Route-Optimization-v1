"""Stage 7: Random Forest model improvement experiments.

This script reuses the exact data-loading and preprocessing pipeline from
`ml/train_model.py`, splits the cleaned dataset once (80:20, random_state=42),
and compares four `RandomForestRegressor` configurations (10, 50, 100, and 200
decision trees) on training time and test-set regression metrics (MAE, RMSE, R²).
"""

import time
import numpy as np
from sklearn.ensemble import RandomForestRegressor
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import train_test_split

# Reuse the exact path, loading, and cleaning functions from train_model.py
# so preprocessing stays 100% consistent without duplicating code.
try:
    from train_model import get_dataset_path, load_travel_matrix, preprocess_travel_matrix
except ImportError:
    from ml.train_model import get_dataset_path, load_travel_matrix, preprocess_travel_matrix


def run_rf_experiment(
    n_trees: int,
    X_train,
    X_test,
    y_train,
    y_test,
) -> dict[str, float | int]:
    """Train one Random Forest configuration and measure time + test metrics."""
    # Create a RandomForestRegressor with `n_trees` decision trees.
    # - random_state=42 keeps tree sampling reproducible across runs.
    # - n_jobs=-1 uses all CPU cores to train trees in parallel.
    rf_model = RandomForestRegressor(
        n_estimators=n_trees,
        random_state=42,
        n_jobs=-1,
    )

    # Measure how long `.fit()` takes using a high-resolution timer.
    # Only training data (X_train, y_train) is used during fitting.
    start_time = time.perf_counter()
    rf_model.fit(X_train, y_train)
    training_seconds = time.perf_counter() - start_time

    # Generate predictions on the held-out test set X_test (never seen during training).
    predictions = rf_model.predict(X_test)

    # Compute standard regression metrics against the true test targets y_test.
    mae = mean_absolute_error(y_test, predictions)
    rmse = float(np.sqrt(mean_squared_error(y_test, predictions)))
    r2 = r2_score(y_test, predictions)

    return {
        "n_trees": n_trees,
        "mae": mae,
        "rmse": rmse,
        "r2": r2,
        "train_time_sec": training_seconds,
    }


def main() -> None:
    # Step 1: Load and clean travel_matrix.csv using the exact train_model.py pipeline.
    dataset_path = get_dataset_path()
    raw_df = load_travel_matrix(dataset_path)
    _, X, y = preprocess_travel_matrix(raw_df)

    # Step 2: Create one fixed 80:20 train-test split (random_state=42).
    # Reusing this exact split across all experiments ensures a fair comparison.
    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.2, random_state=42
    )
    print(
        f"\nFixed train-test split ready: "
        f"{len(X_train):,} train rows / {len(X_test):,} test rows"
    )

    # Step 3: Run four Random Forest experiments with increasing tree counts:
    # - 10 trees:  very fast baseline ensemble, higher variance between trees.
    # - 50 trees:  moderate ensemble size, smoother averaging across trees.
    # - 100 trees: standard Scikit-learn default, balanced speed and stability.
    # - 200 trees: larger ensemble to test whether extra trees improve accuracy
    #              enough to justify the longer training time.
    tree_counts = [10, 50, 100, 200]
    results = []

    print("\nRunning Random Forest tree-count experiments...")
    for n_trees in tree_counts:
        print(f"  -> Training RandomForestRegressor with n_estimators={n_trees}...")
        metrics = run_rf_experiment(n_trees, X_train, X_test, y_train, y_test)
        results.append(metrics)

    # Step 4: Print a comparison table of accuracy vs. training time.
    print("\nRandom Forest Improvement Experiment Results (Test Set):")
    header = (
        f"{'Trees':>7} | {'MAE (min)':>11} | {'RMSE (min)':>11} | "
        f"{'R² Score':>10} | {'Train Time (s)':>14}"
    )
    print(header)
    print("-" * len(header))
    for row in results:
        print(
            f"{row['n_trees']:>7d} | "
            f"{row['mae']:>11.4f} | "
            f"{row['rmse']:>11.4f} | "
            f"{row['r2']:>10.6f} | "
            f"{row['train_time_sec']:>14.3f}"
        )


if __name__ == "__main__":
    main()
